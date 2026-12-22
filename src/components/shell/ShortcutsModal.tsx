import { Modal } from "../ui";

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: Array<[string, string]> = [
  ["Ctrl+K", "Komut Paleti ve hızlı görev penceresi"],
  ["Ctrl+1", "Stüdyo (Ajan Tuvali & Görev Sohbeti)"],
  ["Ctrl+2", "Otomasyon (İş Akışları & Kişisel Asistan)"],
  ["Ctrl+3", "Ekip & Ajanlar (Ajanlar, İş Kutusu, Yetenek)"],
  ["Ctrl+4", "Bilgi & RAG (Klasör İndeksleri & Kararlar)"],
  ["Ctrl+5", "Operasyon (İzleme, OTel & Komut Günlüğü)"],
  ["Ctrl+6", "Sistem & Ayarlar (Sağlayıcılar, CLI, Güvenlik, Hook'lar)"],
  ["Ctrl+N", "Yeni görev / oturum oluştur (Stüdyo)"],
  ["Ctrl+B", "Sol Proje & Görev listesini aç/kapat (Stüdyo)"],
  ["Ctrl+J", "Alt Müfettiş çekmecesini aç/kapat (Stüdyo)"],
  ["Ctrl+\\", "Sağ Görev Sohbeti panelini aç/kapat (Stüdyo)"],
  ["Ctrl+Tekerlek", "Tuval yakınlaştırma (%60 – %140)"],
  ["Enter / Shift+Enter", "Sohbette mesaj gönder / yeni satır"],
  ["Ctrl+?", "Bu klavye kısayolları penceresini aç/kapat"],
  ["Esc", "Açık pencere, menü veya bağlantı modunu kapat"],
];

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  return (
    <Modal open={open} title="Klavye Kısayolları" onClose={onClose} size="md">
      <div className="shortcuts-grid">
        {SHORTCUTS.map(([keys, desc]) => (
          <div key={keys} className="shortcut-row">
            <span>{desc}</span>
            <span className="cmd-kbd">{keys}</span>
          </div>
        ))}
      </div>
    </Modal>
  );
}
