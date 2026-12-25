/**
 * 台灣國定假日資料（依據行政院人事行政總處 115、116 年政府行政機關辦公日曆表）
 * 以及零依賴農曆格式化工具（使用 iPadOS Safari / 現代瀏覽器原生 Intl zh-TW-u-ca-chinese）
 */

window.TW_HOLIDAYS = {
  // ===== 2026 年（民國 115 年）=====
  '2026-01-01': { name: '元旦', short: '元旦' },
  '2026-02-15': { name: '小年夜', short: '小年夜' },
  '2026-02-16': { name: '農曆除夕', short: '除夕' },
  '2026-02-17': { name: '春節初一', short: '初一' },
  '2026-02-18': { name: '春節初二', short: '初二' },
  '2026-02-19': { name: '春節初三', short: '初三' },
  '2026-02-20': { name: '春節補假', short: '補假' },
  '2026-02-27': { name: '和平紀念日補假', short: '補假' },
  '2026-02-28': { name: '和平紀念日', short: '228' },
  '2026-04-03': { name: '兒童節補假', short: '補假' },
  '2026-04-04': { name: '兒童節', short: '兒童節' },
  '2026-04-05': { name: '清明節', short: '清明節' },
  '2026-04-06': { name: '清明節補假', short: '補假' },
  '2026-05-01': { name: '勞動節', short: '勞動節' },
  '2026-06-19': { name: '端午節', short: '端午節' },
  '2026-09-25': { name: '中秋節', short: '中秋節' },
  '2026-09-28': { name: '教師節', short: '教師節' },
  '2026-10-09': { name: '國慶日補假', short: '補假' },
  '2026-10-10': { name: '雙十國慶日', short: '國慶日' },
  '2026-10-25': { name: '台灣光復節', short: '光復節' },
  '2026-10-26': { name: '光復節補假', short: '補假' },
  '2026-12-25': { name: '行憲紀念日', short: '行憲日' },

  // ===== 2027 年（民國 116 年）=====
  '2027-01-01': { name: '元旦', short: '元旦' },
  '2027-02-04': { name: '小年夜', short: '小年夜' },
  '2027-02-05': { name: '農曆除夕', short: '除夕' },
  '2027-02-06': { name: '春節初一', short: '初一' },
  '2027-02-07': { name: '春節初二', short: '初二' },
  '2027-02-08': { name: '春節初三', short: '初三' },
  '2027-02-09': { name: '春節補假', short: '補假' },
  '2027-02-10': { name: '春節補假', short: '補假' },
  '2027-02-28': { name: '和平紀念日', short: '228' },
  '2027-03-01': { name: '和平紀念日補假', short: '補假' },
  '2027-04-04': { name: '兒童節', short: '兒童節' },
  '2027-04-05': { name: '清明節', short: '清明節' },
  '2027-04-06': { name: '兒童節補假', short: '補假' },
  '2027-04-30': { name: '勞動節補假', short: '補假' },
  '2027-05-01': { name: '勞動節', short: '勞動節' },
  '2027-06-09': { name: '端午節', short: '端午節' },
  '2027-09-15': { name: '中秋節', short: '中秋節' },
  '2027-09-28': { name: '教師節', short: '教師節' },
  '2027-10-10': { name: '雙十國慶日', short: '國慶日' },
  '2027-10-11': { name: '國慶日補假', short: '補假' },
  '2027-10-25': { name: '台灣光復節', short: '光復節' },
  '2027-12-24': { name: '行憲紀念日補假', short: '補假' },
  '2027-12-25': { name: '行憲紀念日', short: '行憲日' },
  '2027-12-31': { name: '元旦補假', short: '補假' },

  // ===== 2028 年初銜接 =====
  '2028-01-01': { name: '元旦', short: '元旦' }
};

(function () {
  const LUNAR_DAYS = [
    '', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
    '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
    '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'
  ];

  const MONTH_ALIAS = {
    '冬月': '十一月',
    '臘月': '十二月',
    '閏冬月': '閏十一月',
    '閏臘月': '閏十二月'
  };

  let lunarFormatter = null;
  try {
    lunarFormatter = new Intl.DateTimeFormat('zh-TW-u-ca-chinese', {
      month: 'long',
      day: 'numeric',
      timeZone: 'Asia/Taipei'
    });
  } catch (e) {
    lunarFormatter = null;
  }

  function getLunarParts(date) {
    if (!lunarFormatter) return { month: '', dayNum: 0, dayText: '' };
    try {
      const parts = lunarFormatter.formatToParts(date);
      let month = '';
      let dayRaw = '';
      for (const p of parts) {
        if (p.type === 'month') month = p.value;
        if (p.type === 'day') dayRaw = p.value;
      }
      month = MONTH_ALIAS[month] || month;
      const dayNum = parseInt(dayRaw, 10) || 0;
      const dayText = LUNAR_DAYS[dayNum] || dayRaw;
      return { month, dayNum, dayText };
    } catch (e) {
      return { month: '', dayNum: 0, dayText: '' };
    }
  }

  window.getLunarFull = function (date) {
    const { month, dayText } = getLunarParts(date);
    if (!month || !dayText) return '';
    return `農曆${month}${dayText}`;
  };

  window.getLunarCellLabel = function (date) {
    const { month, dayNum, dayText } = getLunarParts(date);
    if (!dayText) return '';
    if (dayNum === 1 && month) return month;
    return dayText;
  };
})();
