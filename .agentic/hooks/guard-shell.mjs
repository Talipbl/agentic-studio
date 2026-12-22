// Blocks destructive shell commands and asks confirmation for risky network/publish commands.
const DENY_RULES = [
  { re: /\bgit\s+reset\s+--hard\b/i, reason: "git reset --hard komutu geri alınamaz veri kaybına yol açabilir." },
  { re: /\bgit\s+push\b[^\n]*(\s--force\b|\s-f\b)/i, reason: "git push --force komutu uzak geçmişi ezebilir." },
  { re: /\bgit\s+clean\s+-[a-z]*f/i, reason: "git clean -f izlenmeyen dosyaları kalıcı olarak siler." },
  { re: /\brm\s+-[a-z]*r[a-z]*f\b|\brm\s+-[a-z]*f[a-z]*r\b/i, reason: "rm -rf komutu hook politikası tarafından engellendi." },
];

const ASK_RULES = [
  { re: /\bgit\s+push\b/i, reason: "Uzak depoya push yapılmadan önce onay gerekiyor." },
  { re: /\bnpm\s+publish\b/i, reason: "Paket yayınlamadan önce onay gerekiyor." },
  { re: /\bdocker\s+(rm|rmi|system\s+prune|volume\s+rm)\b/i, reason: "Docker silme/temizleme işlemi için onay gerekiyor." },
  { re: /\b(curl|wget|invoke-webrequest|iwr)\b/i, reason: "Ağ isteği yapan komut için onay gerekiyor." },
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

  const command = String(
    input.command ?? input.tool_input?.command ?? "",
  ).trim();

  if (!command) {
    process.stdout.write(JSON.stringify({ permission: "allow" }));
    return;
  }

  for (const rule of DENY_RULES) {
    if (rule.re.test(command)) {
      process.stdout.write(
        JSON.stringify({
          permission: "deny",
          user_message: `Komut engellendi: ${rule.reason} (${command})`,
          agent_message: `Hook bu terminal komutunu engelledi: ${rule.reason}`,
        }),
      );
      return;
    }
  }

  for (const rule of ASK_RULES) {
    if (rule.re.test(command)) {
      process.stdout.write(
        JSON.stringify({
          permission: "ask",
          user_message: `${rule.reason} Komut: ${command}`,
          agent_message: `Hook bu komut için kullanıcı onayı istedi: ${rule.reason}`,
        }),
      );
      return;
    }
  }

  process.stdout.write(JSON.stringify({ permission: "allow" }));
});
