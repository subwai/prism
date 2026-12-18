/** Error returned by the local Prism Host control API with its HTTP status code. */
export class HostControlApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HostControlApiError';
    this.status = status;
  }
}
