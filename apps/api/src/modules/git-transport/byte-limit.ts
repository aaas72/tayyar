import { Transform, type TransformCallback } from 'node:stream';

export class BodyTooLargeError extends Error {}

/** Passes bytes through and errors once more than `max` have flowed. */
export function byteLimit(max: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback: TransformCallback) {
      seen += chunk.length;
      if (seen > max) callback(new BodyTooLargeError(`body exceeds ${max} bytes`));
      else callback(null, chunk);
    },
  });
}
