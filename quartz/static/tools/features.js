/* The feature list. Adding a feature = one file in modules/ and one line here. */
export async function loadFeatures() {
  await import("./modules/people.js");
  await import("./modules/crew.js");
  await import("./modules/dawn.js");
  await import("./modules/larder.js");
  await import("./modules/inventory.js");
  await import("./modules/ship.js");
  await import("./modules/sheet.js");
  await import("./modules/compendium.js");
  await import("./modules/importer.js");
  await import("./modules/levelup.js");
  await import("./modules/harvest.js");
  await import("./modules/enemies.js");
  await import("./modules/weather.js");
}
