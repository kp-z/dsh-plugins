/**
 * R597：城市地图的几何。
 *
 * 前端 `getWorldMap()` 读 /config 的 world_map.positions / roads：
 * - positions[placeId] = { x, y, icon }，坐标是百分比（前端按 left/top % 摆）；
 * - roads 是若干条折线，点也用百分比。
 *
 * 为什么坐标写在这里而不是从世界算：地图是表现层的固定构图，与地点实际几何无关；
 * 写死一版稳定布局比每帧算一个更好排查。街区 id 由 project.ts 的 DISTRICTS 决定，
 * 两边必须同名——改名要一起改（否则地图又认不出来）。
 */
const NODE_LAYOUT: ReadonlyArray<{ id: string; x: number; y: number; icon: string }> = [
  { id: 'place:office.tech_company_1', x: 26, y: 30, icon: 'office' },
  { id: 'place:residential.apartment_1', x: 70, y: 26, icon: 'home' },
  { id: 'place:residential.mini_market', x: 70, y: 40, icon: 'shop' },
  { id: 'place:commercial.city_restaurant', x: 30, y: 66, icon: 'shop' },
  { id: 'place:downtown.city_gym', x: 72, y: 62, icon: 'building' },
  { id: 'place:outdoor.sunset_beach', x: 50, y: 86, icon: 'tree' },
]

/** 几条连线：让地图看起来是连着的城镇，而不是几座孤岛。 */
const ROADS: ReadonlyArray<ReadonlyArray<[number, number]>> = [
  [[26, 30], [50, 48], [70, 26]],
  [[26, 30], [30, 66]],
  [[30, 66], [50, 86], [72, 62]],
  [[70, 26], [72, 62]],
]

export function worldMapOf(): Record<string, unknown> {
  return {
    positions: Object.fromEntries(NODE_LAYOUT.map((node) => [node.id, { x: node.x, y: node.y, icon: node.icon }])),
    roads: ROADS.map((line) => line.map(([x, y]) => [x, y])),
    // 角色在路上时前端用 paths 画轨迹；我们不编轨迹，给空表（前端会跳过）。
    paths: {},
  }
}
