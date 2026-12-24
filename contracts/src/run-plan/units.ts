/** Decimal megabytes, as a person types them. A needed figure rounds up, so typing it is enough. */
export const megabytesUp = (bytes: number): string => `${Math.ceil(bytes / 1_000_000)} MB`;
/** An allowed or reserved figure rounds down, so it never promises more than there is. */
export const megabytesDown = (bytes: number): string => `${Math.floor(bytes / 100_000) / 10} MB`;
