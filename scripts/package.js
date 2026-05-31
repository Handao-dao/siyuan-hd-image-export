const fs = require("fs");
const path = require("path");
const JSZip = require("jszip");

const projectRoot = path.resolve(__dirname, "..");
const distDir = path.join(projectRoot, "dist");
const outputPath = path.join(projectRoot, "package.zip");

function addDirectory(zip, directory, prefix = "") {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = path.join(directory, entry.name);
    const archivePath = path.posix.join(prefix, entry.name);

    if (entry.isDirectory()) {
      addDirectory(zip, absolutePath, archivePath);
      continue;
    }

    zip.file(archivePath, fs.readFileSync(absolutePath));
  }
}

async function main() {
  const zip = new JSZip();
  addDirectory(zip, distDir);

  const archive = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 9 }
  });

  fs.writeFileSync(outputPath, archive);
  console.log(`Created package.zip (${archive.length} bytes)`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
