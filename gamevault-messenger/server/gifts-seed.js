// Стартовый каталог подарков (создаётся один раз, если каталог пуст). Дальше админ управляет каталогом в панели.
// art — эмодзи (работает без файлов-картинок); админ может загрузить свою картинку к любому подарку.
const year = new Date().getUTCFullYear();
const NY_FROM = `${year}-12-01T00:00:00.000Z`;
const NY_UNTIL = `${year + 1}-01-15T23:59:59.000Z`;

export const SEED_GIFTS = [
  { slug: 'smile', name: 'Улыбка', description: 'Бесплатная улыбка — просто чтобы поднять настроение.', rarity: 'common', price: 0, art: '😊', anim: 'pop' },
  { slug: 'wave', name: 'Привет!', description: 'Дружеский взмах рукой.', rarity: 'common', price: 0, art: '👋', anim: 'float' },
  { slug: 'coffee', name: 'Кофе', description: 'Чашка бодрости для хорошего собеседника.', rarity: 'common', price: 5, art: '☕', anim: 'float' },
  { slug: 'cookie', name: 'Печенье', description: 'Сладкое спасибо.', rarity: 'common', price: 5, art: '🍪', anim: 'pop' },
  { slug: 'rose', name: 'Роза', description: 'Классика, которая всегда к месту.', rarity: 'common', price: 10, art: '🌹', anim: 'float' },
  { slug: 'gamepad', name: 'Геймпад', description: 'Для тех, кто живёт играми.', rarity: 'rare', price: 25, art: '🎮', anim: 'shine' },
  { slug: 'trophy', name: 'Кубок победителя', description: 'За выдающиеся достижения.', rarity: 'rare', price: 40, art: '🏆', anim: 'shine' },
  { slug: 'rocket', name: 'Ракета', description: 'Прямиком к звёздам.', rarity: 'epic', price: 100, art: '🚀', anim: 'launch' },
  { slug: 'dragon', name: 'Дракон', description: 'Мифическое существо охраняет твою коллекцию.', rarity: 'epic', price: 150, art: '🐉', anim: 'shine' },
  { slug: 'crown', name: 'Корона', description: 'Для королей и королев лобби.', rarity: 'legendary', price: 300, art: '👑', anim: 'fireworks' },
  { slug: 'sword', name: 'Меч легенд', description: 'Оружие героев, о которых слагают саги.', rarity: 'legendary', price: 400, art: '⚔️', anim: 'fireworks' },
  { slug: 'crystal', name: 'GV-кристалл', description: 'Ограниченная серия — всего 100 штук.', rarity: 'exclusive', price: 600, art: '💎', anim: 'fireworks', stock_limit: 100 },
  { slug: 'snowman', name: 'Снеговик', description: 'Праздничный бесплатный подарок.', rarity: 'common', price: 0, art: '⛄', anim: 'confetti', category: 'holiday', available_from: NY_FROM, available_until: NY_UNTIL },
  { slug: 'tree', name: 'Новогодняя ёлка', description: 'Праздничный подарок на зимние праздники.', rarity: 'rare', price: 20, art: '🎄', anim: 'confetti', category: 'holiday', available_from: NY_FROM, available_until: NY_UNTIL },
  { slug: 'team-badge', name: 'Знак команды GameVault', description: 'Особый подарок от администрации. Купить нельзя.', rarity: 'exclusive', price: 0, art: '🛡️', anim: 'fireworks', category: 'special', admin_only: 1 },
];
