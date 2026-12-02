export interface RawRecordForParsing {
  rawRecordId: string;
  sourceId: string;
  payload: Buffer;
  contentType: string;
  fetchedAt: Date;
  sourceUpdatedAt: Date | null;
}

export interface ParserDiagnostic {
  sourceItemId?: string;
  code: string;
  message: string;
}

export interface ParseResult<T> {
  /** Canonical records accepted for persistence. */
  records: T[];
  /** Source items rejected without aborting the whole document. */
  rejected: ParserDiagnostic[];
  /** Non-fatal mapping or data-quality observations. */
  warnings: ParserDiagnostic[];
  /** Number of source items discovered before validation. */
  sourceItemCount: number;
}

/**
 * Parser versions are immutable. Any change that can alter normalized output
 * must ship under a new parserVersion so historical snapshots remain auditable.
 */
export interface RawRecordParser<T> {
  readonly sourceId: string;
  readonly parserVersion: string;
  supports(contentType: string): boolean;
  parse(input: RawRecordForParsing): Promise<ParseResult<T>>;
}
