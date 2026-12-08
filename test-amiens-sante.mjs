const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];
const BAN_URL = "https://data.geopf.fr/geocodage/search";
const BBOX = "49.84,2.22,49.95,2.38";

const query = `
[out:json][timeout:25];
(
  nwr["amenity"="clinic"](${BBOX});
  nwr["healthcare"="clinic"](${BBOX});
  nwr["amenity"="doctors"](${BBOX});
  nwr["healthcare"="centre"](${BBOX});
  nwr["healthcare"="doctor"](${BBOX});
  nwr["healthcare"="health_centre"](${BBOX});
  nwr["name"~"maison de santé|maison médicale|pôle santé|centre médical|msp",i](${BBOX});
);
out center tags;
`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function queryOverpassWithFallback(ql) {
  for (const endpoint of OVERPASS_ENDPOINTS) {
    let delayMs = 2500;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "ToutPresTerritoire-Test/1.0",
          },
          body: `data=${encodeURIComponent(ql)}`,
        });

        const rawText = await res.text();
        if (res.ok) {
          return { endpoint, status: res.status, data: JSON.parse(rawText) };
        }

        console.warn(
          `[${endpoint}] HTTP ${res.status} (essai ${attempt}/2) : ${rawText
            .replace(/\s+/g, " ")
            .slice(0, 140)}`
        );
      } catch (err) {
        console.warn(
          `[${endpoint}] Erreur réseau (essai ${attempt}/2) : ${err.message}`
        );
      }

      if (attempt < 2) {
        await sleep(delayMs);
        delayMs *= 2;
      }
    }
  }
  throw new Error("Tous les endpoints Overpass testés ont échoué.");
}

async function geocodeBan(adresse) {
  if (!adresse) return null;
  const params = new URLSearchParams({
    q: adresse,
    citycode: "80021",
    limit: "1",
  });
  const res = await fetch(`${BAN_URL}?${params.toString()}`, {
    headers: { "User-Agent": "ToutPresTerritoire-Test/1.0" },
  });
  if (!res.ok) return null;
  const data = await res.json();
  const feat = data?.features?.[0];
  if (!feat) return null;
  const [lon, lat] = feat.geometry?.coordinates || [];
  return {
    label: feat.properties?.label || null,
    postcode: feat.properties?.postcode || null,
    citycode: feat.properties?.citycode || null,
    lat: typeof lat === "number" ? lat : null,
    lon: typeof lon === "number" ? lon : null,
  };
}

async function main() {
  const { endpoint, status, data } = await queryOverpassWithFallback(query);
  console.log("Endpoint utilisé :", endpoint, "| HTTP :", status);

  const elements = Array.isArray(data?.elements) ? data.elements : [];
  console.log(`Éléments OSM trouvés dans la zone : ${elements.length}`);

  for (const el of elements) {
    const tags = el.tags || {};
    const lat = el.lat ?? el.center?.lat ?? null;
    const lon = el.lon ?? el.center?.lon ?? null;
    const rue = [tags["addr:housenumber"], tags["addr:street"]]
      .filter(Boolean)
      .join(" ");
    const adresseBrute = [
      rue,
      tags["addr:postcode"],
      tags["addr:city"] || "Amiens",
    ]
      .filter(Boolean)
      .join(", ");

    const ban = adresseBrute ? await geocodeBan(adresseBrute) : null;

    console.log({
      osm: `${el.type}/${el.id}`,
      nom: tags.name || null,
      healthcare: tags.healthcare || null,
      amenity: tags.amenity || null,
      opening_hours: tags.opening_hours || null,
      telephone: tags.phone || tags["contact:phone"] || null,
      email: tags.email || tags["contact:email"] || null,
      website: tags.website || tags["contact:website"] || null,
      osmCoords: { lat, lon },
      adresseBrute: adresseBrute || null,
      ban,
    });
  }
}

main().catch((err) => {
  console.error("Erreur test Amiens :", err);
  process.exit(1);
});
