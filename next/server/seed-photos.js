import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installDemoPhotos } from "./demo-photos.js";
const directory = fileURLToPath(new URL("../data/", import.meta.url));
const db = new DatabaseSync(path.join(directory, "moment.sqlite"));
try {
  console.log(
    "新增摄影演示记录：" +
      installDemoPhotos(db, path.join(directory, "uploads")),
  );
} finally {
  db.close();
}
