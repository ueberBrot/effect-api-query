export class TaggedList extends Array<number> {
  readonly #tag: string;

  constructor(tag: string) {
    super();
    this.#tag = tag;
    this.push(1);
  }

  override toString() {
    return this.#tag;
  }
}
