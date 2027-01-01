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

export const sparseArray = () => {
  const list = [5, 1];
  Reflect.deleteProperty(list, 0);

  return list;
};
