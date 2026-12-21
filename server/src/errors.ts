export type FriendlyError = {
  code:
    | "quota_exceeded"
    | "auth_expired"
    | "model_unavailable"
    | "tool_busy"
    | "sandbox_blocked"
    | "unknown";
  title: string;
  message: string;
  nextStep: string;
};

export function formatFriendlyError(raw: unknown): FriendlyError {
  const text = raw instanceof Error ? raw.message : String(raw ?? "Bilinmeyen hata");
  const lower = text.toLowerCase();

  if (
    /\b429\b|rate.?limit|quota|insufficient_quota|resource_exhausted|too many requests|kota/i.test(
      lower,
    )
  ) {
    return {
      code: "quota_exceeded",
      title: "Kota veya istek sınırı doldu",
      message: text,
      nextStep: "Birkaç dakika bekleyin veya başka bir model/sağlayıcı seçerek tekrar deneyin.",
    };
  }

  if (
    /\b401\b|\b403\b|unauthorized|invalid.?api.?key|not logged in|login required|session expired|oturum|kimlik/i.test(
      lower,
    )
  ) {
    return {
      code: "auth_expired",
      title: "Oturum düştü veya yetki geçersiz",
      message: text,
      nextStep:
        "CLI aracında yeniden oturum açın (ör. login komutu) veya Sağlayıcılar panelinden API anahtarını güncelleyin.",
    };
  }

  if (
    /model.?not.?found|no.?model|model bulunamad|model yok|sağlayıcı bulunamad|pull/i.test(lower)
  ) {
    return {
      code: "model_unavailable",
      title: "Model bulunamadı veya hazır değil",
      message: text,
      nextStep: "Model listesinden hazır bir model seçin veya Sağlayıcılar/CLI panelinden modelleri yenileyin.",
    };
  }

  if (
    /sandbox|çalışma klasörü dışına|engellendi|izni yok|reddetti/i.test(lower)
  ) {
    return {
      code: "sandbox_blocked",
      title: "Güvenlik veya izin engeli",
      message: text,
      nextStep: "Güvenlik panelinden sandbox modunu ve ajan araç izinlerini kontrol edin.",
    };
  }

  if (
    /etimedout|timeout|zaman aşım|econnrefused|econnreset|503|overloaded|busy|meşgul|ulaşılam/i.test(
      lower,
    )
  ) {
    return {
      code: "tool_busy",
      title: "Araç veya sunucu meşgul / erişilemiyor",
      message: text,
      nextStep: "Yerel servisin (Ollama / CLI / arka uç) çalıştığını doğrulayıp biraz sonra tekrar deneyin.",
    };
  }

  return {
    code: "unknown",
    title: "İşlem tamamlanamadı",
    message: text,
    nextStep: "Girdiyi ve seçili model/çalışma klasörünü kontrol edip tekrar deneyin.",
  };
}
