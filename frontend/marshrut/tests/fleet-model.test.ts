import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Raycaster, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

test("крыша облегчённого НЕФАЗа закрывает кузов по центру и вдоль обоих бортов", async () => {
  const file = new URL("../public/models/nefaz-5299-fleet.glb", import.meta.url);
  const bytes = await readFile(file);
  const { scene } = await new GLTFLoader().parseAsync(new Uint8Array(bytes).buffer, "");
  scene.updateMatrixWorld(true);

  // Координаты модели в метрах: X вдоль кузова, Y вверх, Z поперёк.
  const ray = new Raycaster(new Vector3(), new Vector3(0, -1, 0));
  for (const z of [-0.85, 0, 0.85]) {
    for (let x = -5; x <= 5; x++) {
      ray.ray.origin.set(x, 10, z);
      const [hit] = ray.intersectObject(scene);
      assert.ok(hit && hit.point.y >= 3, `Просвет в крыше при X=${x}, Z=${z}`);
    }
  }
});
