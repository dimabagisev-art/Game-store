import nodemailer from 'nodemailer';

/**
 * Отправка писем. Поддерживается SMTP (SMTP_URL) и Resend (RESEND_API_KEY).
 * В тестах MAIL_TRANSPORT=memory складывает письма в mailer.outbox.
 * Ошибки отправки не пробрасываются наружу (чтобы не раскрывать, существует ли аккаунт), а пишутся в лог.
 */
export function createMailer(cfg) {
  const outbox = [];
  let smtp = null;

  async function send({ to, subject, text }) {
    try {
      if (cfg.mailTransport === 'memory') {
        outbox.push({ to, subject, text, at: Date.now() });
        return true;
      }
      if (cfg.resendKey) {
        const r = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${cfg.resendKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: cfg.mailFrom, to: [to], subject, text }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok) throw new Error(`Resend HTTP ${r.status}`);
        return true;
      }
      if (cfg.smtpUrl) {
        smtp ||= nodemailer.createTransport(cfg.smtpUrl);
        await smtp.sendMail({ from: cfg.mailFrom, to, subject, text });
        return true;
      }
      return false;
    } catch (e) {
      console.error('[mail] не удалось отправить письмо:', e.message);
      return false;
    }
  }

  return { send, outbox, enabled: cfg.mailEnabled };
}

export const mailTemplates = {
  verify: (link) => ({
    subject: 'Подтвердите email — GameVault Messenger',
    text: `Здравствуйте!\n\nЧтобы завершить регистрацию, подтвердите адрес электронной почты:\n${link}\n\nСсылка действует 24 часа. Если вы не регистрировались — просто проигнорируйте письмо.`,
  }),
  reset: (link) => ({
    subject: 'Восстановление пароля — GameVault Messenger',
    text: `Здравствуйте!\n\nЧтобы задать новый пароль, перейдите по ссылке:\n${link}\n\nСсылка действует 1 час и работает один раз. Если вы не запрашивали сброс — проигнорируйте письмо, ваш пароль не изменится.\n\nВажно: сброс пароля не влияет на ключи шифрования — они хранятся только на ваших устройствах.`,
  }),
  alreadyRegistered: () => ({
    subject: 'Попытка регистрации — GameVault Messenger',
    text: 'Кто-то пытался зарегистрировать аккаунт с вашим адресом электронной почты, но аккаунт уже существует. Если это были вы — войдите или воспользуйтесь восстановлением пароля. Если нет — ничего делать не нужно.',
  }),
};
