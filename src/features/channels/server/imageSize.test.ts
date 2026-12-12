import { expect, test } from "bun:test";
import { imageSize } from "./imageSize";

const fixture = async (name: string) =>
  Bun.file(new URL(`./__fixtures__/${name}`, import.meta.url)).bytes();

test("reads a 3×2 image's size from each format's header", async () => {
  for (const name of ["image.png", "image.gif", "image.jpg"])
    expect([name, imageSize(await fixture(name))]).toEqual([name, { width: 3, height: 2 }]);
});

test("a JPEG that EXIF turns a quarter, as a phone's portrait shot, has its displayed size", async () => {
  expect(imageSize(await fixture("image-rotated.jpg"))).toEqual({ width: 2, height: 3 });
});

test("a video, or an image cut short, has no size", async () => {
  expect(imageSize(new TextEncoder().encode("\0\0\0\x18ftypmp42"))).toBeUndefined();
  expect(imageSize((await fixture("image.jpg")).subarray(0, 40))).toBeUndefined();
});
