import { createContext, useContext, type ReactNode } from "react";

/**
 * The id of the gallery / client being edited. The page's address is its slug,
 * which can change hands, so every POST names the row by id.
 */
const RowId = createContext("");

export const ROW_ID_FIELD = "rowId";

export function RowIdProvider({
  value,
  children,
}: {
  value: string;
  children: ReactNode;
}) {
  return <RowId.Provider value={value}>{children}</RowId.Provider>;
}

/** For programmatic submits. */
export const useRowId = () => useContext(RowId);

export function RowIdField() {
  const id = useRowId();
  return id ? <input type="hidden" name={ROW_ID_FIELD} value={id} /> : null;
}
