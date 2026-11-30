export const messages = {
	tr: {
		git_bash_not_found:
			"Git Bash bulunamadı. Git for Windows kurulumunu kontrol edin.",
		shell_preference_failed: "Varsayılan kabuk kaydedilemedi.",
		desktop_required: "TermHub masaüstü uygulamasından açın.",
		workspace_storage: "Çalışma alanları veritabanına erişilemedi.",
		invalid_slug:
			"Kısa ad harf veya rakamla başlamalı. ASCII harf, rakam, tire ve alt çizgi kullanın.",
		invalid_label: "Geçerli bir çalışma alanı adı girin.",
		duplicate_slug: "Bu kısa ad kullanılıyor.",
		invalid_directory: "Var olan bir klasörün tam Windows yolunu girin.",
		terminal_unavailable: "Windows terminal oturumu açılamadı.",
		session_limit: "En fazla 16 açık oturum kullanılabilir.",
		invalid_input: "Komut boş veya çok uzun.",
		input_busy: "Giriş kuyruğu dolu. Tekrar deneyin.",
		session_closed: "Terminal oturumu kapalı.",
	},
	en: {
		git_bash_not_found:
			"Git Bash was not found. Check your Git for Windows installation.",
		shell_preference_failed: "Could not save the default shell.",
		desktop_required: "Open in the TermHub desktop app.",
		workspace_storage: "Could not access the workspace database.",
		invalid_slug:
			"Start the slug with an ASCII letter or digit and use only ASCII letters, digits, hyphens and underscores.",
		invalid_label: "Enter a valid workspace name.",
		duplicate_slug: "This slug is already in use.",
		invalid_directory: "Enter the full Windows path to an existing folder.",
		terminal_unavailable: "Could not open a Windows terminal session.",
		session_limit: "Up to 16 open sessions are supported.",
		invalid_input: "The command is empty or too long.",
		input_busy: "The input queue is full. Try again.",
		session_closed: "The terminal session is closed.",
	},
};

export function errorMessage(error: unknown, showDetails = false) {
	const language = messages.tr;
	if (typeof error === "string" && Object.hasOwn(language, error)) {
		return language[error as keyof typeof language];
	}
	if (showDetails) {
		if (error instanceof Error) return error.message;
		if (typeof error === "string" && error.trim()) return error;
	}
	return "İşlem tamamlanamadı.";
}
