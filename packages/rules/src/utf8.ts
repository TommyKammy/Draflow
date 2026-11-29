/**
 * Sizes of values in compact JSON (as `JSON.stringify` writes them), in UTF-8
 * bytes. Counted directly because `TextEncoder` is not in the ES2022 library
 * and serializing a hostile document just to measure it would cost the memory
 * the limit is there to bound.
 */

/** Bytes of `value` as a JSON string, quotes and escapes included. */
export function jsonStringBytes(value: string): number {
  let bytes = 2;
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit === 0x22 || unit === 0x5c) bytes += 2; // \" and \\
    else if (unit < 0x20) bytes += unit === 0x08 || unit === 0x09 || unit === 0x0a || unit === 0x0c || unit === 0x0d ? 2 : 6;
    else if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && isLowSurrogate(value.charCodeAt(index + 1))) {
      bytes += 4;
      index++;
    } else if (unit >= 0xd800 && unit <= 0xdfff) bytes += 6; // a lone surrogate is written as \uXXXX
    else bytes += 3;
  }
  return bytes;
}

function isLowSurrogate(unit: number): boolean {
  return unit >= 0xdc00 && unit <= 0xdfff;
}

/** Bytes of a JSON primitive. Numbers must be finite. */
export function jsonScalarBytes(value: null | boolean | number | string): number {
  if (value === null) return 4;
  switch (typeof value) {
    case 'boolean':
      return value ? 4 : 5;
    case 'number':
      // JSON and String() agree on every finite number, -0 included ("0"), and both are ASCII.
      return String(value).length;
    default:
      return jsonStringBytes(value);
  }
}

/** Bytes a container adds around `count` members: brackets and separating commas. */
export function jsonContainerBytes(count: number): number {
  return 2 + Math.max(0, count - 1);
}

/** Cuts `value` to at most `length` code units without splitting a surrogate pair. */
export function truncate(value: string, length: number): string {
  if (value.length <= length) return value;
  let end = length;
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return value.slice(0, end);
}
