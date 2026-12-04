/** External identities are opaque UTF-8, scoped by app/environment/game. */
export function opaqueID(value: unknown, limit: number): value is string {
    if (typeof value !== 'string' || !value || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return false;
    try { return encodeURIComponent(value).replace(/%[A-F\d]{2}/gi, 'x').length <= limit; }
    catch { return false; } // Reject unpaired UTF-16 surrogates.
}
export function gameID(value: unknown): value is string {
    return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value) &&
        (value.length < 19 || value <= '9223372036854775807');
}
