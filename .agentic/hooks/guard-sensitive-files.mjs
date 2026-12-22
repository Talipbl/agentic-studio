// Blocks reading or writing sensitive secret/credential files.
const SENSITIVE_PATTERNS = [
  /(^|[\\/])\.env(\..+)?$/i,
  /(^|[\\/])secrets\.json$/i,
  /\.(pem|key|pfx|p12|crt)$/i,
  /(^|[\\/])id_(rsa|ed25519|ecdsa)(\.pub)?$/i,
  /(^|[\\/])\.npmrc$/i,
];

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  raw += chunk;
});
process.stdin.on("end", () => {
  let input = {};
  try {
    input = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    process.stdout.write(JSON.stringify({ permission: "allow" }));
    return;
  }

  const targetPath = String(
    input.file_path ?? input.tool_input?.path ?? "",
  ).trim();

  if (!targetPath) {
    process.stdout.write(JSON.stringify({ permission: "allow" }));
    return;
  }

  const matched = SENSITIVE_PATTERNS.some((re) => re.test(targetPath));
  if (matched) {
    const toolName = String(input.tool_name ?? "dosya aracı");
    process.stdout.write(
      JSON.stringify({
        permission: "deny",
        user_message: `Hassas dosya koruması: "${targetPath}" dosyasına ${toolName} erişimi engellendi.`,
        agent_message: `Hook politikası gereği hassas dosya ("${targetPath}") okunamaz veya değiştirilemez.`,
      }),
    );
    return;
  }

  process.stdout.write(JSON.stringify({ permission: "allow" }));
});
