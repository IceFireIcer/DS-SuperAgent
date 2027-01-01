// Adapted from DS Bot v0.4.14 (Apache-2.0), see NOTICE.
import { createElement as h } from 'react'

const lineIcon = (paths, className) => function LineIcon() {
  return h('svg', { className, width: 15, height: 15, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    paths.map((item, index) => (Array.isArray(item)
      ? h('path', { key: index, d: item[0], className: item[1] })
      : h('path', { key: index, d: item }))))
}
export function GripIcon() {
  return h('svg', { width: 15, height: 15, viewBox: '0 0 20 20', fill: 'currentColor', 'aria-hidden': true },
    [[7.5, 5], [12.5, 5], [7.5, 10], [12.5, 10], [7.5, 15], [12.5, 15]].map(([cx, cy]) => h('circle', { key: `${cx}-${cy}`, cx, cy, r: 1.25 })))
}
export const RefreshIcon = lineIcon(['M15.5 8.5A5.75 5.75 0 0 0 5 6.6', 'M4.5 3.75v3.5H8', 'M4.5 11.5A5.75 5.75 0 0 0 15 13.4', 'M15.5 16.25v-3.5H12'])
export const ArrowUpRightIcon = lineIcon(['M6 14L14 6', 'M8.5 6H14v5.5'])
export const TextIcon = lineIcon(['M4 5h12', 'M4 8.5h12', 'M4 12h9', 'M4 15.5h6'])
export const ImageIcon = lineIcon(['M3.5 4.5h13A1.5 1.5 0 0 1 18 6v8a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 2 14V6a1.5 1.5 0 0 1 1.5-1.5z', 'M6.5 8.2a1.1 1.1 0 1 0 0 .01', 'M3 14l4.2-4.2 3.2 3.2 2.4-2.2 4.2 3.2'])
export const EyeIcon = lineIcon(['M2.5 10s2.8-4.75 7.5-4.75S17.5 10 17.5 10s-2.8 4.75-7.5 4.75S2.5 10 2.5 10z', 'M10 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4z'])
export const SpinnerIcon = lineIcon(['M10 3.5a6.5 6.5 0 1 1-6.5 6.5'])
export const BoltIcon = lineIcon(['M11 2.75L4.75 11H10l-1 6.25L15.25 9H10l1-6.25z'])
export { HideIcon } from './icons.js'
