const fs = require("fs");
const path = require("path");
const { pipeline } = require("stream/promises");
const { spawn } = require("child_process");
const { EventEmitter } = require("events");

// MaxListeners uyarısını önlemek için limit artırıyoruz
EventEmitter.defaultMaxListeners = 100;

const DEFAULT_OUTPUT_DIR = path.join(process.cwd(), "downloads");
const DEFAULT_CONCURRENCY = 8;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0 Safari/537.36";

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help || (!args.url && !args.file && !args.json)) {
    printHelp();
    process.exit(args.help ? 0 : 1);
  }

  fs.mkdirSync(args.outputDir, { recursive: true });

  const ffmpegAvailable = args.noFfmpeg ? false : await hasFfmpeg();
  if (ffmpegAvailable) {
    console.log("ffmpeg bulundu. Videolar MP4/MKV olarak indirilecek.");
  } else {
    console.log("ffmpeg bulunamadi. Yedek JS modu kullanilacak.");
  }

  if (args.json) {
    await processManifest(args, ffmpegAvailable);
    return;
  }

  const urls = args.url ? [args.url] : readUrlFile(args.file);
  if (urls.length === 0) {
    throw new Error("Indirilecek URL bulunamadi.");
  }

  for (let index = 0; index < urls.length; index += 1) {
    const inputUrl = urls[index];
    const label = `[${index + 1}/${urls.length}]`;
    const baseName = sanitizeName(args.name || inferName(inputUrl, index + 1));
    const outputFormat = args.format || "mp4";
    const outputPath = path.join(args.outputDir, `${baseName}.${outputFormat}`);

    console.log(`${label} Hazirlaniyor: ${inputUrl}`);

    try {
      await downloadVideo(inputUrl, outputPath, args, ffmpegAvailable);
      console.log(`${label} Tamamlandi: ${outputPath}`);
    } catch (error) {
      console.error(`${label} Hata: ${error.message}`);
    }
  }
}

function parseArgs(argv) {
  const args = {
    headers: {},
    outputDir: DEFAULT_OUTPUT_DIR,
    concurrency: DEFAULT_CONCURRENCY,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const current = argv[i];

    if (current === "--help" || current === "-h") {
      args.help = true;
    } else if (current === "--url") {
      args.url = argv[++i];
    } else if (current === "--file") {
      args.file = argv[++i];
    } else if (current === "--json") {
      args.json = path.resolve(argv[++i]);
    } else if (current === "--out") {
      args.outputDir = path.resolve(argv[++i]);
    } else if (current === "--name") {
      args.name = argv[++i];
    } else if (current === "--format") {
      args.format = normalizeFormat(argv[++i]);
    } else if (current === "--concurrency") {
      args.concurrency = Math.max(1, Number.parseInt(argv[++i], 10) || DEFAULT_CONCURRENCY);
    } else if (current === "--referer") {
      args.headers.referer = argv[++i];
    } else if (current === "--origin") {
      args.headers.origin = argv[++i];
    } else if (current === "--cookie") {
      args.headers.cookie = argv[++i];
    } else if (current === "--no-ffmpeg") {
      args.noFfmpeg = true;
    } else {
      throw new Error(`Bilinmeyen parametre: ${current}`);
    }
  }

  return args;
}

function printHelp() {
  console.log(`
Kullanim:
  node downloader.js --url "<m3u8-url>"
  node downloader.js --file links.txt
  node downloader.js --json courses.json

Opsiyonlar:
  --out <klasor>         Indirme klasoru (varsayilan: downloads)
  --name <isim>          Tek URL icin cikti dosya adi
  --format <uzanti>      ffmpeg varsa cikti formati: mp4, mkv, ts
  --concurrency <sayi>   JS yedek modunda paralel segment indirme sayisi
  --referer <url>        Isteklere Referer basligi ekler
  --origin <url>         Isteklere Origin basligi ekler
  --cookie <deger>       Isteklere Cookie basligi ekler
  --no-ffmpeg            ffmpeg olsa bile kullanma

JSON modu:
  Top-level kurs klasoru olusturur.
  Her icerik icin ayri alt klasor acip video.mp4 ve Documents/ altina dokumanlari indirir.

Not:
  En iyi sonuc icin ffmpeg kurulu olmali. Bu sayede video ve ses birlikte MP4/MKV olarak indirilir.
  ffmpeg yoksa yalnizca basit, sifresiz ve sesi ayni akista olan HLS playlistleri JS yedek moduyla indirilebilir.
`);
}

function normalizeFormat(value) {
  const normalized = String(value || "").toLowerCase();
  if (!["mp4", "mkv", "ts"].includes(normalized)) {
    throw new Error(`Desteklenmeyen format: ${value}`);
  }

  return normalized;
}

function readUrlFile(filePath) {
  const raw = fs.readFileSync(path.resolve(filePath), "utf8");
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

async function hasFfmpeg() {
  return new Promise((resolve) => {
    const child = spawn("ffmpeg", ["-version"], { stdio: "ignore" });
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(code === 0));
  });
}

async function processManifest(args, ffmpegAvailable) {
  const raw = fs.readFileSync(args.json, "utf8");
  const courses = JSON.parse(raw);

  if (!Array.isArray(courses)) {
    throw new Error("JSON dosyasi bir dizi olmali.");
  }

  for (let courseIndex = 0; courseIndex < courses.length; courseIndex += 1) {
    const course = courses[courseIndex] || {};
    const courseDir = path.join(
      args.outputDir,
      makeOrdinalName(courseIndex + 1, course.title || `course-${courseIndex + 1}`)
    );
    fs.mkdirSync(courseDir, { recursive: true });

    const contents = Array.isArray(course.contents) ? course.contents : [];
    console.log(`Kurs: ${course.title || `course-${courseIndex + 1}`} (${contents.length} icerik)`);

    for (let contentIndex = 0; contentIndex < contents.length; contentIndex += 1) {
      const content = contents[contentIndex] || {};
      const contentDir = path.join(
        courseDir,
        makeOrdinalName(contentIndex + 1, content.title || `content-${contentIndex + 1}`)
      );
      fs.mkdirSync(contentDir, { recursive: true });

      const logPrefix = `[Kurs ${courseIndex + 1}/${courses.length} | Icerik ${contentIndex + 1}/${contents.length}]`;
      console.log(`${logPrefix} ${content.title || "Basliksiz icerik"}`);

      const videoUrl = pickVideoUrl(content);
      if (videoUrl) {
        const outputFormat = args.format || "mp4";
        const videoPath = path.join(contentDir, `video.${outputFormat}`);

        try {
          await downloadVideo(videoUrl, videoPath, args, ffmpegAvailable);
          console.log(`${logPrefix} Video tamamlandi: ${videoPath}`);
        } catch (error) {
          console.error(`${logPrefix} Video hatasi: ${error.message}`);
        }
      }

      const documents = Array.isArray(content.documents) ? content.documents : [];
      if (documents.length > 0) {
        const docsDir = path.join(contentDir, "Documents");
        fs.mkdirSync(docsDir, { recursive: true });

        for (let docIndex = 0; docIndex < documents.length; docIndex += 1) {
          const document = documents[docIndex] || {};
          const baseName = makeOrdinalName(docIndex + 1, document.title || `document-${docIndex + 1}`);

          try {
            const savedPath = await downloadDocument(document.href, docsDir, baseName, args.headers);
            console.log(`${logPrefix} Dokuman tamamlandi: ${savedPath}`);
          } catch (error) {
            console.error(`${logPrefix} Dokuman hatasi: ${error.message}`);
          }
        }
      }
    }
  }
}

function pickVideoUrl(content) {
  if (Array.isArray(content.videoLinks) && content.videoLinks.length > 0) {
    return content.videoLinks.find(Boolean) || null;
  }

  return content.videoLink || null;
}

async function downloadVideo(url, outputPath, args, ffmpegAvailable) {
  if (ffmpegAvailable) {
    await downloadWithFfmpeg(url, outputPath, args);
    return;
  }

  const selectedPlaylist = await resolvePlaylist(url, args.headers);
  const segments = await loadSegments(selectedPlaylist.url, args.headers);
  if (segments.encrypted) {
    throw new Error("Bu playlist sifreli gorunuyor. Sesli/oynatilabilir cikti icin ffmpeg gerekir.");
  }

  if (selectedPlaylist.audioUrl) {
    throw new Error("Bu linkte ses ayri playlistte. Sesli MP4 icin ffmpeg kurulu olmali.");
  }

  if (segments.mediaSegments.length === 0) {
    throw new Error("Playlist icinde indirilebilir segment bulunamadi.");
  }

  const tempDir = `${outputPath}.parts`;
  fs.mkdirSync(tempDir, { recursive: true });

  try {
    await downloadSegments(segments, tempDir, args);
    await mergeSegments(segments, tempDir, outputPath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function downloadWithFfmpeg(url, outputPath, args) {
  const requestHeaders = buildHeaders(args.headers);
  const headerLines = Object.entries(requestHeaders).map(([key, value]) => `${key}: ${value}`);
  const ffmpegArgs = [
    "-y",
    "-headers",
    `${headerLines.join("\r\n")}\r\n`,
    "-i",
    url,
    "-c",
    "copy",
    "-bsf:a",
    "aac_adtstoasc",
    outputPath,
  ];

  await runProcess("ffmpeg", ffmpegArgs);
}

function runProcess(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.setMaxListeners(50);
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} cikis kodu: ${code}`));
      }
    });
  });
}

async function resolvePlaylist(playlistUrl, extraHeaders) {
  const text = await fetchText(playlistUrl, extraHeaders);
  const lines = splitLines(text);
  const audioGroups = parseAudioGroups(lines, playlistUrl);
  const variants = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith("#EXT-X-STREAM-INF")) {
      continue;
    }

    const nextLine = lines[i + 1];
    if (!nextLine || nextLine.startsWith("#")) {
      continue;
    }

    const attributes = parseAttributes(line);
    const audioGroupId = attributes.AUDIO;
    variants.push({
      url: new URL(nextLine, playlistUrl).toString(),
      audioUrl: audioGroupId ? audioGroups.get(audioGroupId) || null : null,
      score: scoreVariant(line),
    });
  }

  if (variants.length === 0) {
    return { url: playlistUrl, audioUrl: null };
  }

  variants.sort((a, b) => b.score - a.score);
  return variants[0];
}

function parseAudioGroups(lines, baseUrl) {
  const groups = new Map();

  for (const line of lines) {
    if (!line.startsWith("#EXT-X-MEDIA")) {
      continue;
    }

    const attributes = parseAttributes(line);
    if (attributes.TYPE !== "AUDIO" || !attributes["GROUP-ID"] || !attributes.URI) {
      continue;
    }

    if (!groups.has(attributes["GROUP-ID"]) || attributes.DEFAULT === "YES") {
      groups.set(attributes["GROUP-ID"], new URL(attributes.URI, baseUrl).toString());
    }
  }

  return groups;
}

function parseAttributes(line) {
  const attributes = {};
  const attributeText = line.includes(":") ? line.slice(line.indexOf(":") + 1) : "";
  const regex = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
  let match;

  while ((match = regex.exec(attributeText))) {
    const key = match[1];
    const rawValue = match[2];
    attributes[key] =
      rawValue.startsWith('"') && rawValue.endsWith('"') ? rawValue.slice(1, -1) : rawValue;
  }

  return attributes;
}

async function loadSegments(playlistUrl, extraHeaders) {
  const text = await fetchText(playlistUrl, extraHeaders);
  const lines = splitLines(text);
  const mediaSegments = [];
  let initSegment = null;
  let encrypted = false;

  for (const line of lines) {
    if (line.startsWith("#EXT-X-KEY")) {
      encrypted = true;
      continue;
    }

    if (line.startsWith("#EXT-X-MAP")) {
      const attributes = parseAttributes(line);
      if (attributes.URI) {
        initSegment = new URL(attributes.URI, playlistUrl).toString();
      }
      continue;
    }

    if (line.startsWith("#")) {
      continue;
    }

    mediaSegments.push(new URL(line, playlistUrl).toString());
  }

  return { initSegment, mediaSegments, encrypted };
}

function splitLines(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function scoreVariant(streamInfLine) {
  const bandwidth = matchNumber(streamInfLine, /BANDWIDTH=(\d+)/);
  const width = matchNumber(streamInfLine, /RESOLUTION=(\d+)x(\d+)/, 1);
  const height = matchNumber(streamInfLine, /RESOLUTION=(\d+)x(\d+)/, 2);
  return bandwidth + width * height;
}

function matchNumber(text, regex, group = 1) {
  const match = text.match(regex);
  return match ? Number.parseInt(match[group], 10) : 0;
}

async function fetchText(url, extraHeaders) {
  const response = await fetch(url, { headers: buildHeaders(extraHeaders) });
  if (!response.ok) {
    throw new Error(`Istek basarisiz (${response.status}): ${url}`);
  }

  return response.text();
}

function buildHeaders(extraHeaders = {}) {
  const headers = {
    "user-agent": USER_AGENT,
    accept: "*/*",
    ...extraHeaders,
  };

  Object.keys(headers).forEach((key) => {
    if (!headers[key]) {
      delete headers[key];
    }
  });

  return headers;
}

async function downloadSegments(segments, tempDir, args) {
  if (segments.initSegment) {
    await downloadFile(segments.initSegment, path.join(tempDir, "000000.init"), args.headers);
  }

  let nextIndex = 0;
  let completed = 0;
  const workerCount = Math.min(args.concurrency, segments.mediaSegments.length);

  const workers = Array.from({ length: workerCount }, () =>
    (async function worker() {
      while (true) {
        const currentIndex = nextIndex;
        nextIndex += 1;

        if (currentIndex >= segments.mediaSegments.length) {
          return;
        }

        const segmentUrl = segments.mediaSegments[currentIndex];
        const targetPath = path.join(tempDir, `${String(currentIndex).padStart(6, "0")}.part`);
        await downloadFile(segmentUrl, targetPath, args.headers);

        completed += 1;
        if (completed === segments.mediaSegments.length || completed % 25 === 0) {
          console.log(`  Segmentler: ${completed}/${segments.mediaSegments.length}`);
        }
      }
    })()
  );

  await Promise.all(workers);
}

async function downloadFile(url, targetPath, extraHeaders) {
  const response = await fetch(url, { headers: buildHeaders(extraHeaders) });
  if (!response.ok || !response.body) {
    throw new Error(`Istek basarisiz (${response.status}): ${url}`);
  }

  const writeStream = fs.createWriteStream(targetPath);
  writeStream.setMaxListeners(50);
  await pipeline(response.body, writeStream);
}

async function mergeSegments(segments, tempDir, outputPath) {
  const writer = fs.createWriteStream(outputPath);
  writer.setMaxListeners(50);

  if (segments.initSegment) {
    await pipeline(fs.createReadStream(path.join(tempDir, "000000.init")), writer, { end: false });
  }

  for (let i = 0; i < segments.mediaSegments.length; i += 1) {
    const partPath = path.join(tempDir, `${String(i).padStart(6, "0")}.part`);
    await pipeline(fs.createReadStream(partPath), writer, { end: false });
  }

  writer.end();
  await onceFinished(writer);
}

function onceFinished(stream) {
  return new Promise((resolve, reject) => {
    stream.on("finish", resolve);
    stream.on("error", reject);
  });
}

async function downloadDocument(url, targetDir, preferredBaseName, extraHeaders) {
  if (!url) {
    throw new Error("Dokuman linki bos.");
  }

  const response = await fetch(url, {
    headers: buildHeaders(extraHeaders),
    redirect: "follow",
  });

  if (!response.ok || !response.body) {
    throw new Error(`Dokuman indirilemedi (${response.status}): ${url}`);
  }

  const finalName = inferDocumentName(response, preferredBaseName);
  const targetPath = uniquePath(path.join(targetDir, finalName));
  const writeStream = fs.createWriteStream(targetPath);
  writeStream.setMaxListeners(50);
  await pipeline(response.body, writeStream);
  return targetPath;
}

function inferDocumentName(response, preferredBaseName) {
  const dispositionName = getFileNameFromContentDisposition(
    response.headers.get("content-disposition")
  );
  const dispositionExt = dispositionName ? path.extname(dispositionName) : "";
  const urlExt = getExtensionFromUrl(response.url);
  const contentTypeExt = extensionFromContentType(response.headers.get("content-type"));
  const baseName = sanitizeName(preferredBaseName);
  const extension = dispositionExt || urlExt || contentTypeExt || ".bin";

  return `${stripExtension(baseName)}${extension}`;
}

function getFileNameFromContentDisposition(value) {
  if (!value) {
    return null;
  }

  const utf8Match = value.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match) {
    return decodeURIComponent(utf8Match[1]);
  }

  const plainMatch = value.match(/filename="?([^"]+)"?/i);
  return plainMatch ? plainMatch[1] : null;
}

function getExtensionFromUrl(url) {
  try {
    const parsed = new URL(url);
    const extension = path.extname(parsed.pathname);
    return extension ? extension.toLowerCase() : "";
  } catch {
    return "";
  }
}

function extensionFromContentType(contentType) {
  const normalized = String(contentType || "").toLowerCase().split(";")[0].trim();
  const map = {
    "application/pdf": ".pdf",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.ms-powerpoint": ".ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
    "text/plain": ".txt",
    "application/zip": ".zip",
    "application/rar": ".rar",
    "application/x-rar-compressed": ".rar",
  };

  return map[normalized] || "";
}

function uniquePath(targetPath) {
  if (!fs.existsSync(targetPath)) {
    return targetPath;
  }

  const parsed = path.parse(targetPath);
  let counter = 2;

  while (true) {
    const candidate = path.join(parsed.dir, `${parsed.name} (${counter})${parsed.ext}`);
    if (!fs.existsSync(candidate)) {
      return candidate;
    }

    counter += 1;
  }
}

function stripExtension(name) {
  const extension = path.extname(name);
  return extension ? name.slice(0, -extension.length) : name;
}

function inferName(url, index) {
  const parsed = new URL(url);
  const lastPathPart = parsed.pathname.split("/").filter(Boolean).pop();
  const withoutExt = (lastPathPart || `video-${index}`).replace(/\.(m3u8|mp4|ts)$/i, "");
  return withoutExt || `video-${index}`;
}

function makeOrdinalName(index, title) {
  return `${String(index).padStart(3, "0")} - ${sanitizeName(title)}`;
}

function sanitizeName(name) {
  return String(name || "untitled")
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
}

main().catch((error) => {
  console.error(`Beklenmeyen hata: ${error.message}`);
  process.exit(1);
});
