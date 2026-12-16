export function isString<T extends string>(value: T | unknown): value is string {
  return Object.prototype.toString.call(value) === '[object String]'
}

export const isASCII = (str: string) => [...str].every(char => char.codePointAt(0)! <= 0x7F)
