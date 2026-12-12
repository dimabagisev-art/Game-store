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

// Письма на трёх языках. Чтобы добавить язык, добавьте ключ в каждый шаблон (запасной язык — ru).
const T = {
  verify: {
    subject: { ru: 'Подтвердите email — GameVault Messenger', uk: 'Підтвердіть email — GameVault Messenger', en: 'Confirm your email — GameVault Messenger' },
    text: {
      ru: (l) => `Здравствуйте!\n\nЧтобы завершить регистрацию, подтвердите адрес электронной почты:\n${l}\n\nСсылка действует 24 часа. Если вы не регистрировались — просто проигнорируйте письмо.`,
      uk: (l) => `Вітаємо!\n\nЩоб завершити реєстрацію, підтвердьте адресу електронної пошти:\n${l}\n\nПосилання діє 24 години. Якщо ви не реєструвалися — просто проігноруйте цей лист.`,
      en: (l) => `Hello!\n\nTo finish signing up, please confirm your email address:\n${l}\n\nThe link is valid for 24 hours. If you did not register, just ignore this message.`,
    },
  },
  reset: {
    subject: { ru: 'Восстановление пароля — GameVault Messenger', uk: 'Відновлення пароля — GameVault Messenger', en: 'Password reset — GameVault Messenger' },
    text: {
      ru: (l) => `Здравствуйте!\n\nЧтобы задать новый пароль, перейдите по ссылке:\n${l}\n\nСсылка действует 1 час и работает один раз. Если вы не запрашивали сброс — проигнорируйте письмо, ваш пароль не изменится.\n\nВажно: сброс пароля не влияет на ключи шифрования — они хранятся только на ваших устройствах.`,
      uk: (l) => `Вітаємо!\n\nЩоб задати новий пароль, перейдіть за посиланням:\n${l}\n\nПосилання діє 1 годину і працює один раз. Якщо ви не запитували скидання — проігноруйте лист, ваш пароль не зміниться.\n\nВажливо: скидання пароля не впливає на ключі шифрування — вони зберігаються лише на ваших пристроях.`,
      en: (l) => `Hello!\n\nTo set a new password, follow this link:\n${l}\n\nThe link is valid for 1 hour and works once. If you did not request a reset, ignore this message — your password will not change.\n\nNote: a password reset does not affect your encryption keys — they are stored only on your devices.`,
    },
  },
  alreadyRegistered: {
    subject: { ru: 'Попытка регистрации — GameVault Messenger', uk: 'Спроба реєстрації — GameVault Messenger', en: 'Sign-up attempt — GameVault Messenger' },
    text: {
      ru: () => 'Кто-то пытался зарегистрировать аккаунт с вашим адресом электронной почты, но аккаунт уже существует. Если это были вы — войдите или воспользуйтесь восстановлением пароля. Если нет — ничего делать не нужно.',
      uk: () => 'Хтось намагався зареєструвати акаунт із вашою адресою електронної пошти, але акаунт уже існує. Якщо це були ви — увійдіть або скористайтеся відновленням пароля. Якщо ні — нічого робити не потрібно.',
      en: () => 'Someone tried to register an account with your email address, but an account already exists. If it was you, sign in or use password recovery. If not, you do not need to do anything.',
    },
  },
  newDevice: {
    subject: { ru: 'Вход с нового устройства — GameVault Messenger', uk: 'Вхід з нового пристрою — GameVault Messenger', en: 'New device sign-in — GameVault Messenger' },
    text: {
      ru: (d) => `В ваш аккаунт выполнен вход с нового устройства.\n\nУстройство: ${d.label}\nIP: ${d.ip}\nВремя: ${d.at}\n\nЕсли это были не вы — немедленно смените пароль и завершите все сеансы в разделе «Настройки → Безопасность».`,
      uk: (d) => `У ваш акаунт виконано вхід із нового пристрою.\n\nПристрій: ${d.label}\nIP: ${d.ip}\nЧас: ${d.at}\n\nЯкщо це були не ви — негайно змініть пароль і завершіть усі сеанси в розділі «Налаштування → Безпека».`,
      en: (d) => `Your account was signed in from a new device.\n\nDevice: ${d.label}\nIP: ${d.ip}\nTime: ${d.at}\n\nIf this was not you, change your password immediately and end all sessions in Settings → Security.`,
    },
  },
  sanction: {
    subject: { ru: 'Ограничение аккаунта — GameVault Messenger', uk: 'Обмеження акаунта — GameVault Messenger', en: 'Account restriction — GameVault Messenger' },
    text: {
      ru: (d) => `К вашему аккаунту применено ограничение.\n\nПричина: ${d.reason}\nДействует до: ${d.until}\n\nЕсли вы считаете, что это ошибка, вы можете подать апелляцию.`,
      uk: (d) => `До вашого акаунта застосовано обмеження.\n\nПричина: ${d.reason}\nДіє до: ${d.until}\n\nЯкщо ви вважаєте, що це помилка, ви можете подати апеляцію.`,
      en: (d) => `A restriction has been applied to your account.\n\nReason: ${d.reason}\nActive until: ${d.until}\n\nIf you believe this is a mistake, you can submit an appeal.`,
    },
  },
};

const pick = (obj, lang) => obj[lang] || obj.ru;
const make = (name) => (lang, arg) => ({ subject: pick(T[name].subject, lang), text: pick(T[name].text, lang)(arg) });
export const mailTemplates = {
  verify: make('verify'),
  reset: make('reset'),
  alreadyRegistered: make('alreadyRegistered'),
  newDevice: make('newDevice'),
  sanction: make('sanction'),
};
