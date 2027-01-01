import * as Schema from "effect/Schema";

import { BatchSize } from "./stream-publications";

const Delay = Schema.Literals([0, 1, 2, 5, 10, 25, 49, 50, 51, 100]);

export const WindowCase = Schema.Struct({
  size: BatchSize,
  deadline: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
  waits: Schema.Array(Delay).check(Schema.isMaxLength(8)),
  quiet: Delay,
  ending: Schema.Literals(["complete", "failure", "cancel"]),
});

export const expectedWindow = ({
  size,
  deadline,
  waits,
  quiet,
  ending,
}: typeof WindowCase.Type) => {
  let elapsed = 0;
  const arrivals = [0];

  for (const wait of waits) {
    elapsed += wait;
    arrivals.push(elapsed);
  }

  const end = elapsed + quiet;
  const values = arrivals.map((_, index) => index + 1);

  const history = (count: number) =>
    size === "latest" ? count : values.slice(0, count);

  const writes = [{ time: 0, count: 1 }];
  let published = 1;

  for (const [index, time] of arrivals.entries()) {
    if (index < published) {
      continue;
    }

    const expires = time + deadline;

    const group = arrivals
      .slice(index, size === "latest" ? undefined : index + size)
      .filter((arrival) => arrival < expires);

    const due = group.length === size ? (group.at(-1) ?? expires) : expires;

    if (due > end) {
      break;
    }

    published += group.length;
    writes.push({ time: due, count: published });
  }

  const visible = [...arrivals, end].map((time, index) => {
    let shown = 1;

    for (const { time: at, count } of writes) {
      if (at > time || count > index + 1) {
        break;
      }

      shown = count;
    }

    return history(shown);
  });

  if (ending !== "cancel" && published < values.length) {
    published = values.length;
    writes.push({ time: end, count: published });
  }

  const cached = history(published);

  return {
    arrivals,
    visible,
    publishedAt: writes.map(({ time }) => time),
    publications: writes.map(({ count }) => history(count)),
    cached,
    outcome: ending === "complete" ? cached : ending,
  };
};
