// Shared Tailwind CSS classes for standardized table scrolling:
// Sticky header row vertically + ONLY the rightmost Actions column frozen on the right.
// Z-index hierarchy sits strictly inside <main z-10> and below TopHeader (z-40) & dropdowns (z-50).

export const TABLE_SCROLL_CONTAINER = 'overflow-auto max-h-[68vh] relative';
export const MODAL_TABLE_SCROLL_CONTAINER =
  'border border-gray-200 rounded-xl overflow-auto max-h-[52vh] relative';

export const TH_STICKY_TOP =
  'sticky top-0 z-20 bg-gray-50 border-b border-gray-200';

export const TH_FROZEN_ACTIONS_RIGHT =
  'sticky top-0 right-0 z-30 bg-gray-50 border-b border-gray-200 shadow-[inset_1px_0_0_#E5E7EB,-4px_0_8px_-4px_rgba(0,0,0,0.08)]';

export const TD_FROZEN_ACTIONS_RIGHT =
  'sticky right-0 z-10 shadow-[inset_1px_0_0_#E5E7EB,-4px_0_8px_-4px_rgba(0,0,0,0.08)]';

export const TH_DARK_STICKY_TOP =
  'sticky top-0 z-20 bg-[#20252B] border-b border-gray-700';

export const TH_DARK_FROZEN_ACTIONS_RIGHT =
  'sticky top-0 right-0 z-30 bg-[#20252B] border-b border-gray-700 shadow-[inset_1px_0_0_#374151,-4px_0_8px_-4px_rgba(0,0,0,0.3)]';
