/**
 * 地点 id → 场景资源键。
 *
 * 两套 id 不能混：
 * - presence.location 用 place:*（世界语义）；
 * - snapshot.scene / presence.scene / scene_state.payload.scene 用「地图资源键」
 *   （company、home_public…）——前端拿它去 /assets/maps/<key>/ 找图，也给 Phaser 当初始场景键。
 *
 * 用错的表现很具体：画布建起来了，但 background.png 一次都不请求。
 */
export const sceneByPlace: Record<string, string> = {
  'place:office.tech_company_1': 'company',
  'place:residential.apartment_1': 'home_public',
  // R660：四栋新住宅用站点自带的卧室户型（../assets/maps/bedroom 等）。
  'place:residential.apartment_2': 'unit_two_bedroom',
  'place:residential.apartment_3': 'unit_three_bedroom',
  'place:residential.apartment_4': 'unit_one_bedroom',
  'place:residential.apartment_5': 'bedroom',
  'place:residential.mini_market': 'convenience_store',
  'place:commercial.city_restaurant': 'restaurant',
  'place:downtown.city_gym': 'gym',
  'place:outdoor.sunset_beach': 'beach',
  // R613：城市地图的六个街区（前端静态表里的 place:<区>）。它们**同样是场景**：
  // 点进去看到的就是这条街。缺了这六条，地图渲染会报
  // `[surface_render] placeToScene 缺少 placeId`，地图整块打不开。
  'place:office': 'office_street',
  'place:residential': 'residential_street',
  'place:commercial': 'commercial_street',
  'place:downtown': 'downtown_street',
  'place:outdoor': 'park',
  'place:agriculture': 'agriculture_street',
}

/** 把 place id 换成场景资源键；已经是键就原样返回。 */
export function sceneKeyOf(placeId: string): string {
  const mapped = sceneByPlace[placeId]
  if (mapped !== undefined) return mapped
  return placeId.startsWith('place:') ? 'home_public' : placeId
}
