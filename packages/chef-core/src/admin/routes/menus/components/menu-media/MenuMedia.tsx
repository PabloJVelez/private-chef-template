import { useCallback, useMemo, useRef, useState } from "react"
import { Button, Label, Text, toast } from "@medusajs/ui"
import { useStorefrontUrl } from "../../../../hooks/chef-workspace"
import { sdk } from "../../../../sdk"

type UploadItem = {
  url: string
  file_id?: string
}

interface MenuMediaProps {
  /** Images of the saved menu: their files are in use until a save without them succeeds. */
  savedUrls: string[]
  value: { images: string[]; image_files: UploadItem[]; thumbnail?: string | null }
  onChange: (next: { images: string[]; image_files: UploadItem[]; thumbnail?: string | null }) => void
}

export function MenuMedia({ value, savedUrls, onChange }: MenuMediaProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const images = value.images || []
  const imageFilesMap = useMemo(() => {
    const map = new Map<string, string | undefined>()
    for (const f of value.image_files || []) {
      map.set(f.url, f.file_id)
    }
    return map
  }, [value.image_files])

  // `/assets/...` is served by the chef's storefront, not by the Admin's origin
  const storefrontUrl = useStorefrontUrl()
  const previewUrl = (url: string) => (url.startsWith("/") ? (storefrontUrl ? storefrontUrl + url : undefined) : url)

  const pickFiles = () => inputRef.current?.click()

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) {
      return
    }

    setIsUploading(true)
    try {
      // Upload files one by one to give feedback and prevent overloading
      const newItems: UploadItem[] = []
      const newUrls: string[] = []

      for (const file of Array.from(files)) {
        const fd = new FormData()
        fd.append("files", file, file.name)

        // Prefer official SDK if available
        // @ts-ignore - uploads resource exists in js-sdk Admin in runtime
        const uploaded = (await sdk.admin.uploads.create(fd)) as any

        // Normalize response to an array
        const list: any[] = Array.isArray(uploaded?.uploads)
          ? uploaded.uploads
          : Array.isArray(uploaded?.files)
          ? uploaded.files
          : Array.isArray(uploaded)
          ? uploaded
          : []
        for (const u of list) {
          const url: string | undefined = u?.url || u?.file_url || u?.download_url || u?.location || u?.signed_url
          const file_id: string | undefined = u?.id || u?.fileId || u?.key || u?.name
          if (!url) {
            console.warn("MenuMedia: upload item missing url", u)
            continue
          }
          const item: UploadItem = { url, file_id }
          newItems.push(item)
          newUrls.push(url)
        }
      }
      onChange({
        images: [...images, ...newUrls],
        image_files: [...(value.image_files || []), ...newItems],
        thumbnail: value.thumbnail ?? (images.length === 0 ? newUrls[0] : value.thumbnail),
      })
    } catch (e) {
      console.error("Upload failed", e)
      toast.error("Upload Failed", { description: "The image could not be uploaded. Please try again." })
    } finally {
      setIsUploading(false)
    }
  }

  const removeAt = useCallback(
    async (index: number) => {
      const url = images[index]
      const restUrls = images.filter((_, i) => i !== index)

      // A file uploaded here and never saved is deleted at once. A saved menu's file is not: if the save fails or is
      // cancelled, the menu still shows it.
      const fileId = imageFilesMap.get(url)
      if (fileId && !savedUrls.includes(url)) {
        try {
          // @ts-ignore - uploads resource exists in js-sdk Admin in runtime
          await sdk.admin.uploads.delete(fileId)
        } catch (e) {
          console.warn("Failed to delete uploaded file", e)
        }
      }

      const nextFiles = (value.image_files || []).filter((f) => f.url !== url)

      const nextThumb = value.thumbnail === url ? (restUrls[0] ?? null) : value.thumbnail
      onChange({ images: restUrls, image_files: nextFiles, thumbnail: nextThumb })
    },
    [images, value.image_files, value.thumbnail, imageFilesMap, savedUrls, onChange]
  )

  const move = (from: number, to: number) => {
    if (to < 0 || to >= images.length) return
    const next = [...images]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    onChange({ images: next, image_files: value.image_files || [], thumbnail: value.thumbnail })
  }

  const setCover = (url: string) => {
    onChange({ images, image_files: value.image_files || [], thumbnail: url })
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <Label>Menu Images</Label>
          <Text size="small" className="text-gray-600">Upload, reorder, and choose a cover image.</Text>
        </div>
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => handleFilesSelected(e.target.files)}
          />
          <Button type="button" variant="secondary" onClick={pickFiles} disabled={isUploading}>
            {isUploading ? "Uploading..." : "+ Add Images"}
          </Button>
        </div>
      </div>

      {images.length === 0 ? (
        <div className="border rounded-md p-6 text-center text-gray-600">
          No images yet. Click “+ Add Images” to upload.
        </div>
      ) : (
        <ul className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
          {images.map((url, index) => (
            <li key={url} className="border rounded-md overflow-hidden">
              <div className="aspect-square bg-gray-100">
                <img src={previewUrl(url)} alt="Menu" className="w-full h-full object-cover" />
              </div>
              <div className="flex items-center justify-between p-2 gap-2">
                <div className="flex items-center gap-2">
                  <Button type="button" variant="secondary" size="small" onClick={() => move(index, index - 1)}>
                    ←
                  </Button>
                  <Button type="button" variant="secondary" size="small" onClick={() => move(index, index + 1)}>
                    →
                  </Button>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant={value.thumbnail === url ? "primary" : "secondary"}
                    size="small"
                    onClick={() => setCover(url)}
                  >
                    {value.thumbnail === url ? "Cover" : "Set Cover"}
                  </Button>
                  <Button type="button" variant="transparent" size="small" onClick={() => removeAt(index)}>
                    ✕
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
