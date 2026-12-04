/**
 * Internal escape hatch for factories and checked constructors. Not exported
 * from the package barrel; consumers validate external strings with `as*Id`.
 */
export function unsafeId(value) {
    return value;
}
