import { randomFillSync } from 'node:crypto';
const COUNTER_BITS = 42;
const COUNTER_LIMIT = 2 ** COUNTER_BITS;
/** A fresh millisecond seeds the counter below half its range, leaving room to count. */
const COUNTER_SEED_LIMIT = 2 ** (COUNTER_BITS - 1);
const MAX_TIMESTAMP = 2 ** 48 - 1;
function hex(value, digits) {
    return value.toString(16).padStart(digits, '0');
}
/** A generator with its own monotonic state. Tests inject the clock and the randomness. */
export function createUuidV7Generator(source = {}) {
    const now = source.now ?? Date.now;
    const random = source.random ??
        ((bytes) => {
            randomFillSync(bytes);
        });
    let lastMs = -1;
    let counter = 0;
    const bytes = new Uint8Array(10);
    return () => {
        random(bytes);
        const clock = Math.floor(now());
        if (!Number.isSafeInteger(clock) || clock < 0 || clock > MAX_TIMESTAMP) {
            throw new RangeError(`UUIDv7 timestamp out of range: ${clock}`);
        }
        if (clock > lastMs) {
            lastMs = clock;
            // 41 random bits: bytes 0..5, top bit of the 42 cleared.
            counter =
                (bytes[0] & 0x01) * 2 ** 40 +
                    bytes[1] * 2 ** 32 +
                    ((bytes[2] << 24) >>> 0) +
                    (bytes[3] << 16) +
                    (bytes[4] << 8) +
                    bytes[5];
            if (counter >= COUNTER_SEED_LIMIT)
                counter -= COUNTER_SEED_LIMIT;
        }
        else {
            // Same millisecond, or the clock stepped back: count forward from the last id.
            counter += 1;
            if (counter >= COUNTER_LIMIT) {
                if (lastMs >= MAX_TIMESTAMP)
                    throw new RangeError('UUIDv7 timestamp exhausted');
                lastMs += 1;
                counter = 0;
            }
        }
        const counterHigh = Math.floor(counter / 2 ** 30); // 12 bits
        const counterLow = counter % 2 ** 30; // 30 bits
        const tail = ((bytes[6] << 24) >>> 0) +
            (bytes[7] << 16) +
            (bytes[8] << 8) +
            bytes[9];
        const time = hex(lastMs, 12);
        // rand_b is 64 bits: the variant `10`, the counter's low 30 bits, then
        // 32 random bits. `high` is its top 32 bits.
        const high = hex(0x80000000 + counterLow, 8);
        return `${time.slice(0, 8)}-${time.slice(8, 12)}-7${hex(counterHigh, 3)}-${high.slice(0, 4)}-${high.slice(4, 8)}${hex(tail, 8)}`;
    };
}
/** The process-wide generator every id factory shares. */
export const uuidv7 = createUuidV7Generator();
/** The Unix millisecond timestamp a UUIDv7 carries, or `undefined` for any other spelling. */
export function uuidv7Timestamp(value) {
    if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/.test(value))
        return undefined;
    return Number.parseInt(value.slice(0, 8) + value.slice(9, 13), 16);
}
