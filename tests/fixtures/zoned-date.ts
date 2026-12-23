export class ZonedDate extends Date {
  readonly timeZone: string;

  constructor(timeZone: string) {
    super(0);
    this.timeZone = timeZone;
  }
}
