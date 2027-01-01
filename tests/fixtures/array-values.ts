export const sparseArray = () => {
  const list = [5, 1];
  Reflect.deleteProperty(list, 0);

  return list;
};

export const cyclicList = () => {
  const list: unknown[] = [];
  list.push(list);

  return list;
};
