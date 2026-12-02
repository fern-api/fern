import { DATE_TIME, DATE_TIME_RFC_2822 } from "../examples.js";

describe("DATE_TIME_RFC_2822", () => {
    it("names the right day of the week, so strict parsers accept it", () => {
        expect(new Date(DATE_TIME_RFC_2822).toUTCString()).toBe("Mon, 15 Jan 2024 09:30:00 GMT");
    });

    it("is the same instant as DATE_TIME", () => {
        expect(new Date(DATE_TIME_RFC_2822).getTime()).toBe(new Date(DATE_TIME).getTime());
    });
});
