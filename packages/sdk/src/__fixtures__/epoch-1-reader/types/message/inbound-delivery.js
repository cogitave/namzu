/** Bounded validation for persisted or JavaScript-authored delivery references. */
export function isInboundDeliveryRef(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return false;
    const candidate = value;
    return ['namespace', 'id', 'digest'].every((key) => {
        const field = candidate[key];
        return (typeof field === 'string' &&
            field.length > 0 &&
            field.length <= 512 &&
            [...field].every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127));
    });
}
