// A split's immutable route is independent of its mutable model and effort preferences.
// Existing parts stay unconstrained. Only SQL NULL represents an absent constraint.
export const sql = /* sql */ `
ALTER TABLE splits ADD COLUMN exact_route TEXT CHECK (exact_route IS NULL OR json_type(exact_route) = 'object');
`;
