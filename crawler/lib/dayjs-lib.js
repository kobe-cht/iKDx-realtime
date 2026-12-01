// Day.js 統一配置檔案
import dayjs from 'dayjs';
import isoWeek from 'dayjs/plugin/isoWeek.js';
import isSameOrBefore from 'dayjs/plugin/isSameOrBefore.js';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter.js';
import utc from 'dayjs/plugin/utc.js';

// 擴展 dayjs 支援 ISO 週與日期比較功能
dayjs.extend(isoWeek);
dayjs.extend(isSameOrBefore);
dayjs.extend(isSameOrAfter);
dayjs.extend(utc);

export default dayjs;
