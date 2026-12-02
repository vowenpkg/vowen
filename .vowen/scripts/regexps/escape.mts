// The runtime requires Node 26, which provides the standard escaping algorithm.
export const escapeRegExp: (value: string) => string = RegExp.escape
