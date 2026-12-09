// Vercel Node.js 서버리스 함수. 비공개 REST 키는 서버 환경 변수에서만 읽는다.
const LOCAL = 'https://dapi.kakao.com/v2/local/search/';
const NAVI = 'https://apis-navi.kakaomobility.com/v1/';
const validPoint = p => p && Number.isFinite(p.x) && Number.isFinite(p.y)
  && Math.abs(p.x) <= 180 && Math.abs(p.y) <= 90;
function coordinate(value) {
  return value == null || String(value).trim() === '' ? null : Number(value);
}
const problem = (status, message) => Object.assign(new Error(message), { status });

function requestFor(body) {
  const { action, query, page = 1, origin, destination, destinations } = body;
  if (['address', 'keyword'].includes(action)) {
    if (typeof query !== 'string' || !query.trim() || query.length > 250 || !Number.isInteger(page) || page < 1 || page > 45)
      throw problem(400, '검색어 또는 검색 페이지를 확인해 주세요.');
    const params = new URLSearchParams({query: query.trim(), size: '15', page: String(page)});
    if (action === 'address') params.set('analyze_type', 'exact');
    return {url: LOCAL + action + '.json?' + params};
  }
  if (!validPoint(origin)) throw problem(400, '출발 좌표를 확인해 주세요.');
  if (action === 'batch') {
    if (!Array.isArray(destinations) || !destinations.length || destinations.length > 30 || !destinations.every(validPoint))
      throw problem(400, '다중 목적지 좌표를 확인해 주세요.');
    // 각 결과를 요청 순서가 아닌 key로 원래 목적지에 연결한다.
    return {url: NAVI + 'destinations/directions', data: {
      origin: {x: origin.x, y: origin.y},
      destinations: destinations.map(({x,y}, i) => ({x,y,key:String(i)})),
      radius: 10000, priority: 'DISTANCE'
    }};
  }
  if (!['summary','detail'].includes(action) || !validPoint(destination))
    throw problem(400, '길찾기 요청 내용을 확인해 주세요.');
  const params = new URLSearchParams({
    origin: [origin.x, origin.y].join(','), destination: [destination.x, destination.y].join(','),
    priority: 'DISTANCE', summary: String(action === 'summary'), alternatives: 'false'
  });
  return {url: NAVI + 'directions?' + params};
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', 'https://keonho3103-eng.github.io');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({message:'POST 요청만 사용할 수 있습니다.'});
  try {
    const key = process.env.KAKAO_REST_API_KEY;
    if (!key) throw problem(503, 'REST API 키가 설정되지 않았습니다. 운영자가 서버 환경 변수를 설정해야 합니다.');
    let body;
    try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
    catch { throw problem(400, '요청 형식이 올바르지 않습니다.'); }
    const {url, data} = requestFor(body || {});
    const response = await fetch(url, {
      method: data ? 'POST' : 'GET',
      headers: {Authorization: 'KakaoAK ' + key, ...(data && {'Content-Type':'application/json'})},
      body: data && JSON.stringify(data), signal: AbortSignal.timeout(15000)
    });
    if (response.status === 429) throw problem(429, '카카오 API 이용 한도를 초과했습니다. 사용량을 확인한 뒤 다시 시도해 주세요.');
    if ([401,403].includes(response.status)) throw problem(response.status, '카카오 API 인증 또는 이용 권한을 확인해 주세요. 운영자의 키 설정 확인이 필요합니다.');
    if (!response.ok) throw problem(502, '카카오에서 요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    const json = await response.json();
    if (['address','keyword'].includes(body.action)) {
      if (!Array.isArray(json.documents)) throw problem(502, '주소 검색 응답을 확인할 수 없습니다.');
      return res.status(200).json({more: json.meta?.is_end === false, items: json.documents.map(d => ({
        x: coordinate(d.x), y: coordinate(d.y), title: d.place_name || d.road_address?.address_name || d.address_name,
        address: d.road_address_name || d.road_address?.address_name || d.address_name,
        lot: d.address?.address_name || d.address_name
      }))});
    }
    if (!Array.isArray(json.routes) || !json.routes.length) throw problem(502, '경로 조회 응답에 구간 정보가 없습니다.');
    // 상세 요청에만 도로 꼭짓점을 전달한다. 빠진 좌표를 직선으로 보충하지 않는다.
    return res.status(200).json({routes: json.routes.map(r => ({
      key:r.key, code:r.result_code, message:r.result_msg,
      distance:r.summary?.distance, duration:r.summary?.duration,
      ...(body.action === 'detail' && {roads:r.sections?.flatMap(section =>
        section.roads?.length ? section.roads.map(road => road.vertexes) : [null])})
    }))});
  } catch (err) {
    return res.status(err.status || 502).json({message: err.status ? err.message :
      '카카오 서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.'});
  }
};
