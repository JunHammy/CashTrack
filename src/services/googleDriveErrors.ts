export type GoogleDriveErrorKind = 'auth' | 'network' | 'quota' | 'other' | 'conflict'

export class GoogleDriveError extends Error {
  readonly kind: GoogleDriveErrorKind
  readonly status?: number

  constructor(kind: GoogleDriveErrorKind, message: string, status?: number, options?: ErrorOptions) {
    super(message, options)
    this.name = 'GoogleDriveError'
    this.kind = kind
    this.status = status
  }
}
