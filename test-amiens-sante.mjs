const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const BAN_URL = "https://data.geopf.fr/geocodage/search";

// Emprise approximative d'Amiens : sud, ouest, nord, est
const BBOX = "49.84,2.22,49.95,2.38";

const query = `
[out:json][timeout:30];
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
  const res = await fetch(OVERPASS_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "ToutPresTerritoire-Test/1.0",
    },
    body: `data=${encodeURIComponent(query)}`,
  });

  console.log("Overpass status:", res.status, res.statusText);
  const rawText = await res.text();
  console.log("Longueur réponse Overpass:", rawText.length);

  if (!res.ok) {
    console.error("Réponse Overpass :", rawText.slice(0, 500));
    process.exit(1);
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    console.error("Réponse non-JSON :", rawText.slice(0, 500));
    process.exit(1);
  }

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
