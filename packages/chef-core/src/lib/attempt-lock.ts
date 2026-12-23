/** One lock per acceptance (event-acceptance.ts): accepting, finishing, cancelling and selling its tickets never interleave. */
export const attemptLock = (attemptId: string) => 'chef-accept:' + attemptId;
