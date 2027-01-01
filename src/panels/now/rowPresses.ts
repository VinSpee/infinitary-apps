export type RowControl = "start" | "pin";

/** A press on a row's Start or pin the app has not made: the row as it stood, and the refusal once it answered. */
export type RowPress = { updatedAt: number; refusal: string | null };

/** The last such press on each control of each row. */
export type RowPresses = Readonly<Record<string, RowPress>>;

type Row = { id: string; updatedAt: number };

const keyOf = (row: Row, on: RowControl) => `${on} ${row.id}`;

/** The press on this control, until its row changes. */
export function rowPressOf(presses: RowPresses, row: Row, on: RowControl): RowPress | undefined {
  const press = presses[keyOf(row, on)];
  return press?.updatedAt === row.updatedAt ? press : undefined;
}

export function withRowPress(
  presses: RowPresses,
  row: Row,
  on: RowControl,
  press: RowPress,
): RowPresses {
  return { ...presses, [keyOf(row, on)]: press };
}

/** The presses once `press` has its answer, which speaks for its own control alone, unless pressed again since. */
export function withRowAnswer(
  presses: RowPresses,
  row: Row,
  on: RowControl,
  press: RowPress,
  refusal: string | null,
): RowPresses {
  const key = keyOf(row, on);
  if (presses[key] !== press) return presses;
  const { [key]: _answered, ...rest } = presses;
  return refusal === null ? rest : { ...rest, [key]: { ...press, refusal } };
}
