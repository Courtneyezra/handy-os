/** The operator program will not do what was asked: bad arguments, or a value its setter refuses. Nothing was changed. */
export class OperatorRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OperatorRefusal';
  }
}
