import { DATE_TIME, DATE_TIME_RFC_2822 } from "../examples.js";

describe("DATE_TIME_RFC_2822", () => {
    it("names the right day of the week, so strict parsers accept it", () => {
        // JS Date ignores the weekday when parsing, so compare against the weekday it computes.
        expect(DATE_TIME_RFC_2822.replace("+0000", "GMT")).toBe(new Date(DATE_TIME_RFC_2822).toUTCString());
    });

    it("is the same instant as DATE_TIME", () => {
        expect(new Date(DATE_TIME_RFC_2822).getTime()).toBe(new Date(DATE_TIME).getTime());
    });
});
