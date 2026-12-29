/* ============================================================================
- CLOUDFLARE WORKER — BANDA REPRISE (src/index.js)
- Backend D1 (SQLite) + Rotas /api e /ics + Rotas/Pedágios OSM + OneSignal v16
- ============================================================================ */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400"
};

const TIMEZONE_SP = "America/Sao_Paulo";
const ORIGEM_FIXA_REUNIAO_CEP = "14700-425";
const OSM_USER_AGENT = "BandaRepriseWebApp/4.0 (contato@bandareprise.com.br)";

const PERFIS_PRODUTORES = ["master", "produtor_evento", "produtor_musical"];
const PERFIS_EQUIPES = ["master", "produtor_evento", "produtor_organizacional"];
const PERFIS_REUNIOES = ["master", "produtor_evento", "produtor_organizacional"];
const PERFIS_COMUNICADOS = ["master", "produtor_evento", "produtor_musical", "produtor_organizacional"];

const CONFIG_PADRAO = {
  SENHA_PADRAO: "reprise123",
  IDLE_TIMEOUT: "3600000",
  SYNC_INTERVAL_MS: "20000",
  PRECO_GASOLINA: "6.10",
  CONSUMO_KM_L: "9.5",
  TARIFA_GASOLINA: "0.6",
  TARIFA_PEDAGIO_KM: "0.14",
  VALOR_MEDIO_PRACA_PEDAGIO: "11.80",
  COR_PRIMARIA: "#1F3864",
  COR_SECUNDARIA: "#2E75B6",
  BANNER_URL: "",
  NOME_BANDA: "Banda Reprise",
  ALIMENTACAO_PADRAO: ""
};

const INVALIDACAO_ABAS_POR_ACAO = {
  trocarSenha: ["USUARIOS"],
  criarEvento: ["AGENDA"],
  atualizarEvento: ["AGENDA"],
  deletarEvento: ["AGENDA"],
  salvarEquipe: ["EQUIPES"],
  salvarTodasEquipes: ["EQUIPES"],
  cadastrarUsuario: ["USUARIOS", "CONTATOS"],
  alternarStatusUsuario: ["USUARIOS"],
  resetarSenhaUsuario: ["USUARIOS"],
  calcularDespesas: ["DESPESAS"],
  salvarReuniao: ["REUNIOES"],
  salvarSub: ["SUBS"],
  salvarCache: ["USUARIOS", "CACHE_ADICIONAIS"],
  uploadArquivo: ["ARQUIVOS"],
  enviarComunicado: ["COMUNICADOS"],
  deletarComunicado: ["COMUNICADOS"],
  registrarPagamento: ["PAGAMENTOS"],
  anexarComprovantePagamento: ["PAGAMENTOS", "VISTOS"],
  deletarPagamento: ["PAGAMENTOS", "VISTOS"],
  sugerirEvento: ["EVENTOS_SUGERIDOS"],
  atualizarStatusSugestao: ["EVENTOS_SUGERIDOS"],
  deletarSugestaoEvento: ["EVENTOS_SUGERIDOS"],
  registrarVisto: ["VISTOS", "PAGAMENTOS"],
  salvarMesaSomCompleta: ["MESAS_SOM", "MESA_SOM_CANAL", "MESA_SOM_RETORNO"],
  uploadCenaMesaSom: ["MESAS_SOM"],
  salvarCanalSom: ["MESAS_SOM", "MESA_SOM_CANAL"],
  salvarRetornoSom: ["MESAS_SOM", "MESA_SOM_RETORNO"],
  salvarMapaLuz: ["MAPA_PALCO_LUZ"],
  salvarCenaMesaLuz: ["CENAS_LUZ"],
  uploadCenaMesaLuz: ["CENAS_LUZ"],
  deletarCenaMesaLuz: ["CENAS_LUZ"],
  salvarConfig: ["CONFIG"]
};

function jsonResp(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS
    }
  });
}

function gerarId(prefixo) {
  return `${prefixo}_${crypto.randomUUID().split("-")[0].toUpperCase()}`;
}

function limparCPF(cpf) {
  const d = String(cpf || "").replace(/\D/g, "");
  return d.length > 0 && d.length < 11 ? ("00000000000" + d).slice(-11) : d;
}

function validarCPF(cpf) {
  const c = String(cpf || "").replace(/\D/g, "");
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  let soma = 0;
  for (let i = 0; i < 9; i++) soma += parseInt(c.charAt(i), 10) * (10 - i);
  let resto = (soma * 10) % 11;
  if (resto === 10) resto = 0;
  if (resto !== parseInt(c.charAt(9), 10)) return false;
  soma = 0;
  for (let i = 0; i < 10; i++) soma += parseInt(c.charAt(i), 10) * (11 - i);
  resto = (soma * 10) % 11;
  if (resto === 10) resto = 0;
  return resto === parseInt(c.charAt(10), 10);
}

async function sha256Hex(texto) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(texto)));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function gerarSalt() {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

function parseNumero(val, padrao = 0) {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  const limpo = String(val ?? "").replace(/R\$/gi, "").replace(/\s+/g, "").trim();
  if (!limpo) return padrao;
  const norm = limpo.includes(",") && limpo.includes(".")
    ? limpo.replace(/\./g, "").replace(",", ".")
    : limpo.replace(",", ".");
  const n = Number(norm);
  return Number.isFinite(n) ? n : padrao;
}

function hojeISO_SP() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE_SP,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function formatarDataHoraBR(msOuStr) {
  if (!msOuStr) return "";
  const dt = new Date(Number(msOuStr) || msOuStr);
  if (Number.isNaN(dt.getTime())) return String(msOuStr);
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: TIMEZONE_SP,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(dt);
}

function normalizarEstruturaBateria(val) {
  const bruto = String(val ?? "").trim();
  if (!bruto) return "";
  const mapa = {
    acustica: "Acústica",
    "acústica": "Acústica",
    eletronica: "Eletrônica",
    "eletrônica": "Eletrônica",
    "possui corpo": "Possui corpo",
    corpo: "Possui corpo"
  };
  return mapa[bruto.toLowerCase()] || bruto;
}

function extrairEstruturaBateriaDeObs(obs) {
  const m = String(obs || "").match(/bateria\s*[:\-–]\s*(ac[úu]stica|eletr[ôo]nica|possui\s+corpo)/i);
  return m ? normalizarEstruturaBateria(m[1]) : "";
}

function sanitizarObservacoesParaUsuario(obsRaw, podeVerDetalhesInternos) {
  const texto = String(obsRaw || "").trim();
  if (!texto || podeVerDetalhesInternos) return texto;
  return texto
    .split(/\s*\|\s*/)
    .map(p => p.trim())
    .filter(p => p && !/^(alimenta[cç][aã]o|forma[cç][aã]o|pagamento|contrato|dura[cç][aã]o)\s*:/i.test(p))
    .join(" | ")
    .trim();
}

function parseParticipantesIDs(val) {
  if (Array.isArray(val)) return val.map(x => String(x || "").trim()).filter(Boolean);
  return String(val || "").split(",").map(x => x.trim()).filter(Boolean);
}

function sanitizarHtml(html) {
  if (!html) return "";
  return String(html)
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son\w+\s*=\s*(['"]).*?\1/gi, "")
    .replace(/javascript:/gi, "");
}

function exigirPerfil(usuario, permitidos) {
  if (!permitidos.includes(String(usuario.Perfil || "").trim())) {
    throw new Error(`Acesso negado para o perfil "${usuario.Perfil}".`);
  }
}

/* ============================================================================
- MOTOR DE ROTAS E PEDÁGIOS GRATUITO (ViaCEP + Nominatim + OSRM + Overpass)
- ============================================================================ */

function decodificarPolyline(encoded) {
  const pontos = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    let b, shift = 0, result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += (result & 1) ? ~(result >> 1) : (result >> 1);

    pontos.push([lat / 1e5, lng / 1e5]);
  }
  return pontos;
}

function distanciaMetros(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatarDuracaoSegundos(segundos) {
  const totalMin = Math.max(1, Math.round(Number(segundos || 0) / 60));
  const horas = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (horas > 0 && mins > 0) return `${horas}h ${mins}min`;
  if (horas > 0) return `${horas}h`;
  return `${mins}min`;
}

async function geocodificarLocalBrasil(entrada) {
  const bruto = String(entrada || "").trim();
  if (!bruto) return null;

  const candidatos = [];
  const cepMatch = bruto.match(/\b(\d{5})-?(\d{3})\b/);

  if (cepMatch) {
    const cepDigits = cepMatch[1] + cepMatch[2];
    try {
      const rCep = await fetch(`https://viacep.com.br/ws/${cepDigits}/json/`);
      if (rCep.ok) {
        const j = await rCep.json();
        if (!j.erro) {
          const endRua = [j.logradouro, j.bairro, j.localidade, j.uf, "Brasil"].filter(Boolean).join(", ");
          const endCidade = [j.localidade, j.uf, "Brasil"].filter(Boolean).join(", ");
          if (endRua) candidatos.push(endRua);
          if (endCidade && endCidade !== endRua) candidatos.push(endCidade);
        }
      }
    } catch (e) {}
  }

  candidatos.push(bruto.toLowerCase().includes("brasil") ? bruto : `${bruto}, Brasil`);

  for (const q of candidatos) {
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=br&q=${encodeURIComponent(q)}`;
      const resp = await fetch(url, {
        headers: {
          "User-Agent": OSM_USER_AGENT,
          "Accept-Language": "pt-BR,pt;q=0.9"
        }
      });
      if (!resp.ok) continue;
      const lista = await resp.json();
      if (Array.isArray(lista) && lista.length > 0) {
        return {
          lat: Number(lista[0].lat),
          lon: Number(lista[0].lon),
          endereco: String(lista[0].display_name || q)
        };
      }
    } catch (e) {}
  }

  return null;
}

async function detectarPedagiosOverpass(pontosRota, cfg) {
  const valorMedioPraca = parseNumero(cfg.VALOR_MEDIO_PRACA_PEDAGIO, 11.80);
  if (!Array.isArray(pontosRota) || pontosRota.length < 2) {
    return { temPedagio: false, pracasIda: 0, valorIdaVolta: 0, detalhe: "Sem pedágio na rota" };
  }

  let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
  for (const pt of pontosRota) {
    if (pt[0] < minLat) minLat = pt[0];
    if (pt[0] > maxLat) maxLat = pt[0];
    if (pt[1] < minLng) minLng = pt[1];
    if (pt[1] > maxLng) maxLng = pt[1];
  }

  if ((maxLat - minLat) > 6 || (maxLng - minLng) > 6) {
    return { temPedagio: false, pracasIda: 0, valorIdaVolta: 0, detalhe: "Rota muito longa para consulta automática de praças" };
  }

  const bbox = `${(minLat - 0.03).toFixed(4)},${(minLng - 0.03).toFixed(4)},${(maxLat + 0.03).toFixed(4)},${(maxLng + 0.03).toFixed(4)}`;
  const query = `[out:json][timeout:12];(node["barrier"="toll_booth"](${bbox});node["highway"="toll_gantry"](${bbox}););out;`;

  const servidores = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter"
  ];

  let json = null;
  let ultimoErro = "";

  for (const url of servidores) {
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          "User-Agent": OSM_USER_AGENT
        },
        body: "data=" + encodeURIComponent(query)
      });

      if (resp.ok) {
        json = await resp.json();
        break;
      } else {
        ultimoErro = `HTTP ${resp.status}`;
      }
    } catch (e) {
      ultimoErro = e.message || "Falha de conexão";
    }
  }

  if (!json) {
    return {
      temPedagio: false,
      pracasIda: 0,
      valorIdaVolta: 0,
      detalhe: `Consulta de praças indisponível (${ultimoErro})`
    };
  }

  const elementos = Array.isArray(json.elements) ? json.elements : [];

  const amostra = [];
  const passo = Math.max(1, Math.floor(pontosRota.length / 250));
  for (let i = 0; i < pontosRota.length; i += passo) amostra.push(pontosRota[i]);
  amostra.push(pontosRota[pontosRota.length - 1]);

  const pracasEncontradas = [];
  for (const el of elementos) {
    const pertoDaRota = amostra.some(pt => distanciaMetros(el.lat, el.lon, pt[0], pt[1]) <= 400);
    if (pertoDaRota) {
      const jaContada = pracasEncontradas.some(pr => distanciaMetros(el.lat, el.lon, pr.lat, pr.lon) <= 1000);
      if (!jaContada) pracasEncontradas.push({ lat: el.lat, lon: el.lon });
    }
  }

  const pracasIda = pracasEncontradas.length;
  if (pracasIda > 0) {
    const valorIdaVolta = Number((pracasIda * 2 * valorMedioPraca).toFixed(2));
    return {
      temPedagio: true,
      pracasIda,
      valorIdaVolta,
      detalhe: `${pracasIda} praça(s)/trecho via OSM (R$ ${valorMedioPraca.toFixed(2).replace(".", ",")}/praça)`
    };
  }

  return { temPedagio: false, pracasIda: 0, valorIdaVolta: 0, detalhe: "Sem pedágio na rota" };
}

    const json = await resp.json();
    const elementos = Array.isArray(json.elements) ? json.elements : [];

    const amostra = [];
    const passo = Math.max(1, Math.floor(pontosRota.length / 120));
    for (let i = 0; i < pontosRota.length; i += passo) amostra.push(pontosRota[i]);
    amostra.push(pontosRota[pontosRota.length - 1]);

    const pracasEncontradas = [];
    for (const el of elementos) {
      const pertoDaRota = amostra.some(pt => distanciaMetros(el.lat, el.lon, pt[0], pt[1]) <= 250);
      if (pertoDaRota) {
        const jaContada = pracasEncontradas.some(pr => distanciaMetros(el.lat, el.lon, pr.lat, pr.lon) <= 750);
        if (!jaContada) pracasEncontradas.push({ lat: el.lat, lon: el.lon });
      }
    }

    const pracasIda = pracasEncontradas.length;
    if (pracasIda > 0) {
      const valorIdaVolta = Number((pracasIda * 2 * valorMedioPraca).toFixed(2));
      return {
        temPedagio: true,
        pracasIda,
        valorIdaVolta,
        detalhe: `${pracasIda} praça(s)/trecho via OSM (R$ ${valorMedioPraca.toFixed(2).replace(".", ",")}/praça)`
      };
    }
  } catch (e) {}

  return { temPedagio: false, pracasIda: 0, valorIdaVolta: 0, detalhe: "Sem pedágio na rota" };
}

async function calcularRotaEntreLocais(origemTexto, destinoTexto, cfg) {
  const [orig, dest] = await Promise.all([
    geocodificarLocalBrasil(origemTexto),
    geocodificarLocalBrasil(destinoTexto)
  ]);

  if (!orig) throw new Error(`Não foi possível localizar a origem "${origemTexto}".`);
  if (!dest) throw new Error(`Não foi possível localizar o destino "${destinoTexto}".`);

  const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${orig.lon},${orig.lat};${dest.lon},${dest.lat}?overview=full&geometries=polyline`;
  const respOsrm = await fetch(osrmUrl, {
    headers: { "User-Agent": OSM_USER_AGENT }
  });

  if (!respOsrm.ok) {
    throw new Error(`Erro ao consultar rota (OSRM HTTP ${respOsrm.status}).`);
  }

  const dataOsrm = await respOsrm.json();
  const rota = dataOsrm.routes && dataOsrm.routes[0];
  if (!rota) {
    throw new Error("Nenhuma rota rodoviária encontrada entre origem e destino.");
  }

  const distKmIda = Number(((rota.distance || 0) / 1000).toFixed(1));
  const durSegIda = Number(rota.duration || 0);
  const pontos = rota.geometry ? decodificarPolyline(rota.geometry) : [];
  const infoPedagio = await detectarPedagiosOverpass(pontos, cfg);

  return {
    origemEndereco: orig.endereco,
    destinoEndereco: dest.endereco,
    distanciaKmIda: distKmIda,
    distanciaKmIdaVolta: Number((distKmIda * 2).toFixed(1)),
    durSegIda,
    tempoViagemIda: formatarDuracaoSegundos(durSegIda),
    tempoViagemIdaVolta: formatarDuracaoSegundos(durSegIda * 2),
    infoPedagio
  };
}

/* ============================================================================
- SCHEMA D1, SYNC E ONESIGNAL
- ============================================================================ */

async function garantirSchemaBase(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS usuarios (
      id TEXT PRIMARY KEY,
      nome TEXT NOT NULL,
      cpf TEXT UNIQUE NOT NULL,
      senha_hash TEXT NOT NULL,
      senha_provisoria INTEGER NOT NULL DEFAULT 1,
      perfil TEXT NOT NULL DEFAULT 'musico',
      email TEXT DEFAULT '',
      telefone TEXT DEFAULT '',
      cache_base REAL NOT NULL DEFAULT 0,
      ativo INTEGER NOT NULL DEFAULT 1,
      instrumento TEXT DEFAULT ''
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS sessoes (
      token TEXT PRIMARY KEY,
      cpf TEXT NOT NULL,
      criado_em INTEGER NOT NULL,
      ultima_acao INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS agenda (
      id_evento TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      cidade TEXT NOT NULL,
      local TEXT NOT NULL,
      endereco TEXT DEFAULT '',
      cep TEXT DEFAULT '',
      horario_show_acustico TEXT DEFAULT '',
      horario_show_banda TEXT DEFAULT '',
      horario_inicio_evento TEXT DEFAULT '',
      cache_total REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Confirmado',
      observacoes TEXT DEFAULT '',
      participantes_ids TEXT NOT NULL DEFAULT '',
      estrutura_bateria TEXT DEFAULT ''
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS equipes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      id_evento TEXT NOT NULL,
      equipe TEXT NOT NULL,
      musico_id TEXT NOT NULL,
      horario_saida TEXT DEFAULT '',
      horario_montagem_inicio TEXT DEFAULT '',
      horario_montagem_fim TEXT DEFAULT ''
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS cache_adicionais (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      id_evento TEXT NOT NULL,
      musico_id TEXT NOT NULL,
      nome_adicional TEXT NOT NULL,
      instrumento TEXT NOT NULL,
      valor REAL NOT NULL DEFAULT 0
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS subs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      instrumento TEXT NOT NULL,
      telefone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      valor_sugerido REAL NOT NULL DEFAULT 0
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS contatos (
      musico_id TEXT PRIMARY KEY,
      nome TEXT NOT NULL,
      telefone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      emergencia TEXT DEFAULT ''
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS despesas (
      id_evento TEXT PRIMARY KEY,
      gasolina REAL NOT NULL DEFAULT 0,
      pedagio REAL NOT NULL DEFAULT 0,
      hotel REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      observacoes TEXT DEFAULT ''
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS reunioes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      id_evento TEXT NOT NULL,
      data TEXT NOT NULL,
      titulo TEXT NOT NULL,
      conteudo_html TEXT NOT NULL,
      autor TEXT NOT NULL,
      data_criacao INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS arquivos (
      id_drive TEXT PRIMARY KEY,
      id_evento TEXT NOT NULL DEFAULT 'GERAL',
      nome_arquivo TEXT NOT NULL,
      url_drive TEXT NOT NULL,
      autor TEXT NOT NULL,
      data_upload INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS comunicados (
      id_comunicado TEXT PRIMARY KEY,
      id_evento TEXT NOT NULL,
      titulo TEXT NOT NULL,
      mensagem TEXT NOT NULL,
      autor TEXT NOT NULL,
      data_envio INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS pagamentos (
      id_pagamento TEXT PRIMARY KEY,
      musico_id TEXT NOT NULL,
      musico_nome TEXT NOT NULL,
      eventos_ids TEXT DEFAULT '',
      eventos_json TEXT DEFAULT '[]',
      valor_total REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Pago',
      nome_comprovante TEXT DEFAULT '',
      url_drive TEXT DEFAULT '',
      id_drive TEXT DEFAULT '',
      observacoes TEXT DEFAULT '',
      data_envio INTEGER NOT NULL,
      autor TEXT NOT NULL,
      visto_em INTEGER DEFAULT 0
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS eventos_sugeridos (
      id_sugestao TEXT PRIMARY KEY,
      autor_id TEXT NOT NULL,
      autor_nome TEXT NOT NULL,
      data TEXT NOT NULL,
      cidade TEXT NOT NULL,
      local TEXT NOT NULL,
      endereco TEXT DEFAULT '',
      cep TEXT DEFAULT '',
      horario_inicio TEXT DEFAULT '',
      observacoes TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Adicionado',
      criado_em INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS vistos (
      chave_item TEXT NOT NULL,
      tipo TEXT NOT NULL,
      id_item TEXT NOT NULL,
      usuario_id TEXT NOT NULL,
      usuario_nome TEXT NOT NULL,
      visto_em INTEGER NOT NULL,
      PRIMARY KEY (chave_item, usuario_id)
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS mesas_som (
      nome_mesa TEXT PRIMARY KEY,
      canais_json TEXT NOT NULL,
      retornos_json TEXT NOT NULL,
      atualizado_em INTEGER NOT NULL,
      cena_nome TEXT DEFAULT '',
      cena_url TEXT DEFAULT '',
      cena_id_drive TEXT DEFAULT '',
      cena_data INTEGER DEFAULT 0
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS mapas_luz (
      id_evento TEXT PRIMARY KEY,
      itens_json TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS cenas_luz (
      id_cena TEXT PRIMARY KEY,
      id_evento TEXT NOT NULL,
      nome_mesa TEXT NOT NULL,
      cena_nome TEXT DEFAULT '',
      cena_url TEXT DEFAULT '',
      cena_id_drive TEXT DEFAULT '',
      cena_data INTEGER DEFAULT 0,
      autor TEXT DEFAULT ''
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS config (
      chave TEXT PRIMARY KEY,
      valor TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS sync_versoes (
      aba TEXT PRIMARY KEY,
      versao INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS push_lembretes (
      chave TEXT PRIMARY KEY,
      enviado_em INTEGER NOT NULL
    )`)
  ]);

  const master = await db.prepare("SELECT id FROM usuarios WHERE cpf = '37167257818'").first();
  if (!master) {
    const salt = gerarSalt();
    const hash = `${salt}:${await sha256Hex(salt + "reprise123")}`;
    await db.prepare(
      `INSERT INTO usuarios (id, nome, cpf, senha_hash, senha_provisoria, perfil, ativo, instrumento)
       VALUES (?, ?, '37167257818', ?, 0, 'master', 1, '')`
    ).bind(gerarId("USR"), "Administrador Master", hash).run();
  }
}

async function marcarSyncAbas(db, abas) {
  const agora = Date.now();
  const stmts = (abas || []).map(aba =>
    db.prepare("INSERT INTO sync_versoes (aba, versao) VALUES (?, ?) ON CONFLICT(aba) DO UPDATE SET versao = excluded.versao")
      .bind(String(aba), agora)
  );
  if (stmts.length) await db.batch(stmts);
  return obterSyncEstado(db);
}

async function obterSyncEstado(db) {
  const rows = await db.prepare("SELECT aba, versao FROM sync_versoes").all();
  const abas = {};
  let v = 0;
  for (const r of (rows.results || [])) {
    const ts = Number(r.versao || 0);
    abas[r.aba] = ts;
    if (ts > v) v = ts;
  }
  return { v, abas };
}

async function lerConfig(db) {
  const cfg = { ...CONFIG_PADRAO };
  const rows = await db.prepare("SELECT chave, valor FROM config").all();
  for (const r of (rows.results || [])) {
    if (r.chave) cfg[String(r.chave)] = String(r.valor ?? "");
  }
  return cfg;
}

async function dispararOneSignal(env, titulo, mensagem, idsExternos = null, url = "") {
  const appId = String(env.ONESIGNAL_APP_ID || "").trim();
  const restKey = String(env.ONESIGNAL_REST_API_KEY || "").trim();
  if (!appId || !restKey || !mensagem) return { ok: false, ignorado: true };

  const body = {
    app_id: appId,
    target_channel: "push",
    headings: { pt: titulo, en: titulo },
    contents: { pt: mensagem, en: mensagem },
    url: url || String(env.WEBAPP_URL || "https://josuesantosss.github.io/reprise/")
  };

  if (Array.isArray(idsExternos) && idsExternos.length > 0) {
    body.include_aliases = { external_id: idsExternos.map(String) };
  } else {
    body.included_segments = ["Subscribed Users"];
  }

  const resp = await fetch("https://api.onesignal.com/notifications", {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `Key ${restKey}`
    },
    body: JSON.stringify(body)
  });
  return { ok: resp.ok, status: resp.status };
}

function sanitizarUsuarioRow(u) {
  return {
    ID: u.id,
    Nome: u.nome,
    CPF: limparCPF(u.cpf),
    SenhaProvisoria: Boolean(u.senha_provisoria),
    Perfil: String(u.perfil || "").trim(),
    Email: u.email || "",
    Telefone: u.telefone || "",
    Cache: parseNumero(u.cache_base, 0),
    Ativo: Boolean(u.ativo),
    Instrumento: u.instrumento || ""
  };
}

async function mapearEscalasUsuario(db, usuarioID) {
  const mapa = {};
  if (!usuarioID) return mapa;
  const rows = await db.prepare("SELECT * FROM equipes WHERE musico_id = ?").bind(String(usuarioID)).all();
  for (const eq of (rows.results || [])) {
    mapa[eq.id_evento] = {
      equipe: `Equipe ${eq.equipe}`,
      saida: eq.horario_saida || "-",
      montagemInicio: eq.horario_montagem_inicio || "-",
      montagemFim: eq.horario_montagem_fim || "-"
    };
  }
  return mapa;
}

async function listarEventos(db, filtros, usuario, escalasPre = null) {
  const f = filtros || {};
  const perfil = String(usuario.Perfil || "").trim();
  const ehOrg = perfil === "produtor_organizacional";
  const ehGestor = ["master", "produtor_evento"].includes(perfil);
  const podeVerDetalhesInternos = ehGestor || ehOrg;
  const ehMaster = perfil === "master";
  const uid = String(usuario.ID || "").trim();
  const escalas = escalasPre || await mapearEscalasUsuario(db, uid);

  const rows = await db.prepare("SELECT * FROM agenda ORDER BY data ASC").all();
  let eventos = (rows.results || []).map(ev => {
    const escala = escalas[ev.id_evento] || null;
    const partIds = parseParticipantesIDs(ev.participantes_ids);
    const participo = partIds.length > 0 ? partIds.includes(uid) : Boolean(escala);
    const estruturaBateria = normalizarEstruturaBateria(
      ev.estrutura_bateria || extrairEstruturaBateriaDeObs(ev.observacoes)
    );
    return {
      ID_Evento: ev.id_evento,
      Data: String(ev.data || "").slice(0, 10),
      Cidade: String(ev.cidade || ""),
      Local: String(ev.local || ""),
      Endereco: String(ev.endereco || ""),
      CEP: String(ev.cep || ""),
      Estrutura_Bateria: estruturaBateria,
      Horario_Show_Acustico: String(ev.horario_show_acustico || ""),
      Horario_Show_Banda: String(ev.horario_show_banda || ""),
      Horario_Inicio_Evento: String(ev.horario_inicio_evento || ""),
      Cache_Total: ehGestor ? parseNumero(ev.cache_total, 0) : 0,
      Status: String(ev.status || "Confirmado"),
      Observacoes: sanitizarObservacoesParaUsuario(ev.observacoes, podeVerDetalhesInternos),
      Participantes_IDs: partIds,
      Participo: participo,
      Eh_Evento_Usuario: false,
      Autor_ID: "",
      Autor_Nome: "",
      Minha_Equipe: escala ? escala.equipe : "",
      Minha_Saida: escala ? escala.saida : "",
      Minha_Montagem_Inicio: escala ? escala.montagemInicio : "",
      Minha_Montagem_Fim: escala ? escala.montagemFim : ""
    };
  });

  if (ehOrg) {
    eventos = eventos.filter(e => String(e.Status).toLowerCase() === "confirmado");
  } else if (!ehGestor || f.apenasMeusConfirmados === true) {
    eventos = eventos.filter(e => String(e.Status).toLowerCase() === "confirmado" && e.Participo);
  }

  if (!ehOrg) {
    const sugs = await db.prepare("SELECT * FROM eventos_sugeridos WHERE LOWER(status) NOT IN ('arquivado','cancelado')").all();
    const usrEvs = (sugs.results || [])
      .filter(s => ehMaster || String(s.autor_id) === uid)
      .map(s => ({
        ID_Evento: s.id_sugestao,
        ID_Sugestao: s.id_sugestao,
        Data: String(s.data || "").slice(0, 10),
        Cidade: String(s.cidade || ""),
        Local: String(s.local || ""),
        Endereco: String(s.endereco || ""),
        CEP: String(s.cep || ""),
        Estrutura_Bateria: "",
        Horario_Show_Acustico: "",
        Horario_Show_Banda: "",
        Horario_Inicio_Evento: String(s.horario_inicio || ""),
        Cache_Total: 0,
        Status: "Confirmado",
        Status_Origem: String(s.status || "Adicionado"),
        Observacoes: String(s.observacoes || ""),
        Participantes_IDs: [],
        Participo: true,
        Eh_Evento_Usuario: true,
        Autor_ID: String(s.autor_id || ""),
        Autor_Nome: String(s.autor_nome || "Usuário"),
        Criado_Em: formatarDataHoraBR(s.criado_em),
        Minha_Equipe: "",
        Minha_Saida: "",
        Minha_Montagem_Inicio: "",
        Minha_Montagem_Fim: ""
      }));
    eventos = eventos.concat(usrEvs);
  }

  if (f.mes) eventos = eventos.filter(e => e.Data.startsWith(f.mes));
  if (f.status && (ehGestor || ehOrg) && !ehOrg) {
    eventos = eventos.filter(e => e.Status.toLowerCase() === String(f.status).toLowerCase());
  }
  if (f.cidade) {
    const q = String(f.cidade).toLowerCase();
    eventos = eventos.filter(e => e.Cidade.toLowerCase().includes(q));
  }

  eventos.sort((a, b) => a.Data.localeCompare(b.Data));
  return { ok: true, eventos };
}

async function obterBootstrap(db, usuario) {
  const perfil = String(usuario.Perfil || "").trim();
  const podeEquipes = PERFIS_EQUIPES.includes(perfil);
  const ehMaster = perfil === "master";
  const ehOrg = perfil === "produtor_organizacional";
  const hoje = hojeISO_SP();

  const escalas = ehOrg ? {} : await mapearEscalasUsuario(db, usuario.ID);
  const evRes = await listarEventos(db, {}, usuario, escalas);
  const eventos = evRes.eventos || [];

  const proximosShows = ehOrg
    ? []
    : eventos
        .filter(e => !e.Eh_Evento_Usuario && e.Data >= hoje && String(e.Status).toLowerCase() === "confirmado" && e.Participo)
        .slice(0, 4)
        .map(ev => ({
          ID_Evento: ev.ID_Evento,
          Data: ev.Data,
          Cidade: ev.Cidade,
          Local: ev.Local,
          Status: ev.Status,
          Estrutura_Bateria: ev.Estrutura_Bateria,
          Horario_Inicio_Evento: ev.Horario_Inicio_Evento,
          Horario_Show_Acustico: ev.Horario_Show_Acustico,
          Horario_Show_Banda: ev.Horario_Show_Banda,
          Minha_Equipe: ev.Minha_Equipe || "Escalado no evento",
          Minha_Saida: ev.Minha_Saida || "-",
          Minha_Montagem_Inicio: ev.Minha_Montagem_Inicio || "-",
          Minha_Montagem_Fim: ev.Minha_Montagem_Fim || "-"
        }));

  const arqRows = ehOrg
    ? { results: [] }
    : await db.prepare("SELECT * FROM arquivos ORDER BY data_upload DESC").all();
  const arquivos = (arqRows.results || []).map(a => ({
    ID_Drive: a.id_drive,
    ID_Evento: a.id_evento || "GERAL",
    Nome_Arquivo: a.nome_arquivo,
    URL_Drive: a.url_drive,
    Autor: a.autor,
    Data_Upload: a.data_upload
  }));

  const comRows = await db.prepare("SELECT * FROM comunicados ORDER BY data_envio DESC").all();
  const comunicados = (comRows.results || []).map(c => ({
    ID_Comunicado: c.id_comunicado,
    ID_Evento: c.id_evento || "GERAL",
    Titulo: c.titulo,
    Mensagem: c.mensagem,
    Autor: c.autor,
    Data_Envio: formatarDataHoraBR(c.data_envio)
  }));

  const pagRows = ehOrg
    ? { results: [] }
    : ehMaster
      ? await db.prepare("SELECT * FROM pagamentos ORDER BY data_envio DESC").all()
      : await db.prepare("SELECT * FROM pagamentos WHERE musico_id = ? ORDER BY data_envio DESC").bind(usuario.ID).all();

  const pagamentos = (pagRows.results || []).map(p => {
    let evs = [];
    try { evs = JSON.parse(p.eventos_json || "[]"); } catch (e) {}
    return {
      ID_Pagamento: p.id_pagamento,
      Musico_ID: p.musico_id,
      Musico_Nome: p.musico_nome,
      Eventos_IDs: String(p.eventos_ids || "").split(",").map(s => s.trim()).filter(Boolean),
      Eventos: evs,
      Valor_Total: parseNumero(p.valor_total, 0),
      Status: p.status || "Pago",
      Nome_Comprovante: p.nome_comprovante || "",
      URL_Drive: p.url_drive || "",
      Observacoes: p.observacoes || "",
      Data_Envio: formatarDataHoraBR(p.data_envio),
      Autor: p.autor,
      Visto_Em: p.visto_em ? formatarDataHoraBR(p.visto_em) : ""
    };
  });

  const vstRows = ehMaster
    ? await db.prepare("SELECT * FROM vistos").all()
    : await db.prepare("SELECT * FROM vistos WHERE usuario_id = ?").bind(usuario.ID).all();

  const vistos = (vstRows.results || []).map(v => ({
    Chave_Item: v.chave_item,
    Tipo: v.tipo,
    ID_Item: v.id_item,
    Usuario_ID: v.usuario_id,
    Usuario_Nome: v.usuario_nome,
    Visto_Em: formatarDataHoraBR(v.visto_em)
  }));

  const payload = {
    config: await lerConfig(db),
    sync: await obterSyncEstado(db),
    proximosShows,
    eventos,
    arquivos,
    comunicados,
    pagamentos,
    vistos
  };

  if (podeEquipes) {
    const uRows = await db.prepare("SELECT * FROM usuarios WHERE ativo = 1 ORDER BY nome ASC").all();
    payload.usuarios = (uRows.results || []).map(sanitizarUsuarioRow);
  }

  if (ehMaster) {
    const sRows = await db.prepare("SELECT * FROM eventos_sugeridos ORDER BY criado_em DESC").all();
    payload.eventosSugeridos = (sRows.results || []).map(s => ({
      ID_Sugestao: s.id_sugestao,
      Autor_ID: s.autor_id,
      Autor_Nome: s.autor_nome,
      Data: String(s.data || "").slice(0, 10),
      Cidade: s.cidade,
      Local: s.local,
      Endereco: s.endereco,
      CEP: s.cep,
      Horario_Inicio: s.horario_inicio,
      Observacoes: s.observacoes,
      Status: s.status,
      Criado_Em: formatarDataHoraBR(s.criado_em)
    }));
  }

  return payload;
}

/* ============================================================================
- ROTEADOR DE AÇÕES (/api)
- ============================================================================ */

async function rotearAcao(env, action, token, data) {
  const db = env.DB;
  await garantirSchemaBase(db);
  const p = data || {};

  if (action === "autenticar") {
    const cpf = limparCPF(p.cpf);
    if (!validarCPF(cpf)) return { ok: false, erro: "CPF inválido. Verifique os 11 dígitos." };
    if (!p.senha) return { ok: false, erro: "Informe sua senha." };

    const row = await db.prepare("SELECT * FROM usuarios WHERE cpf = ?").bind(cpf).first();
    if (!row || !row.ativo) return { ok: false, erro: "CPF ou senha incorretos ou usuário inativo." };

    const [salt, hashEsperado] = String(row.senha_hash || "").split(":");
    const hashAtual = await sha256Hex((salt || "") + String(p.senha));
    if (!salt || hashAtual !== hashEsperado) return { ok: false, erro: "CPF ou senha incorretos." };

    const novoToken = `${crypto.randomUUID()}_${Date.now()}`;
    const agora = Date.now();
    await db.prepare("INSERT INTO sessoes (token, cpf, criado_em, ultima_acao) VALUES (?, ?, ?, ?)")
      .bind(novoToken, cpf, agora, agora).run();

    const usuario = sanitizarUsuarioRow(row);
    const bootstrap = await obterBootstrap(db, usuario);
    return {
      ok: true,
      token: novoToken,
      trocaObrigatoria: usuario.SenhaProvisoria,
      usuario,
      config: bootstrap.config,
      bootstrap
    };
  }

  if (action === "logout") {
    if (token) await db.prepare("DELETE FROM sessoes WHERE token = ?").bind(String(token)).run();
    return { ok: true };
  }

  const sess = await db.prepare("SELECT token, cpf FROM sessoes WHERE token = ?").bind(String(token || "")).first();
  if (!sess) return { ok: false, sessaoExpirada: true, erro: "Sessão inválida ou encerrada." };

  const uRow = await db.prepare("SELECT * FROM usuarios WHERE cpf = ? AND ativo = 1").bind(limparCPF(sess.cpf)).first();
  if (!uRow) return { ok: false, sessaoExpirada: true, erro: "Usuário indisponível." };

  await db.prepare("UPDATE sessoes SET ultima_acao = ? WHERE token = ?").bind(Date.now(), sess.token).run();
  const u = sanitizarUsuarioRow(uRow);

  let res;
  switch (action) {
    case "checkSync":
      res = { ok: true, sync: await obterSyncEstado(db) };
      break;
    case "validarToken": {
      const boot = await obterBootstrap(db, u);
      res = { ok: true, usuario: u, bootstrap: boot, config: boot.config };
      break;
    }
    case "bootstrap":
      res = { ok: true, usuario: u, bootstrap: await obterBootstrap(db, u) };
      break;
    case "trocarSenha": {
      const cfg = await lerConfig(db);
      const nova = String(p.novaSenha || "");
      if (nova.length < 6) return { ok: false, erro: "A nova senha deve ter no mínimo 6 caracteres." };
      if (nova.toLowerCase() === String(cfg.SENHA_PADRAO || "reprise123").toLowerCase()) {
        return { ok: false, erro: "Escolha uma senha diferente da senha inicial padrão." };
      }
      const salt = gerarSalt();
      const hash = `${salt}:${await sha256Hex(salt + nova)}`;
      await db.prepare("UPDATE usuarios SET senha_hash = ?, senha_provisoria = 0 WHERE id = ?").bind(hash, u.ID).run();
      res = { ok: true, mensagem: "Senha alterada com sucesso." };
      break;
    }
    case "dashboard": {
      const boot = await obterBootstrap(db, u);
      res = { ok: true, proximosShows: boot.proximosShows };
      break;
    }
    case "listarEventos":
      res = await listarEventos(db, p.filtros || {}, u);
      break;
    case "criarEvento": {
      exigirPerfil(u, ["master", "produtor_evento"]);
      if (!p.Data || !p.Cidade || !p.Local) return { ok: false, erro: "Preencha Data, Cidade e Local." };
      const participantes = parseParticipantesIDs(p.Participantes_IDs);
      if (!participantes.length) return { ok: false, erro: "Selecione pelo menos 1 usuário participante do evento." };

      const id = gerarId("EVT");
      const status = String(p.Status || "Confirmado");
      const estruturaBateria = normalizarEstruturaBateria(
        p.Estrutura_Bateria || extrairEstruturaBateriaDeObs(p.Observacoes)
      );

      await db.prepare(
        `INSERT INTO agenda (id_evento, data, cidade, local, endereco, cep, horario_show_acustico, horario_show_banda, horario_inicio_evento, cache_total, status, observacoes, participantes_ids, estrutura_bateria)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        id, String(p.Data), String(p.Cidade), String(p.Local), String(p.Endereco || ""), String(p.CEP || ""),
        String(p.Horario_Show_Acustico || ""), String(p.Horario_Show_Banda || ""), String(p.Horario_Inicio_Evento || ""),
        parseNumero(p.Cache_Total, 0), status, String(p.Observacoes || ""), participantes.join(","), estruturaBateria
      ).run();

      const suprimirPush = Boolean(p.Suprimir_Push) || ["orçamento", "orcamento"].includes(status.toLowerCase());
      if (!suprimirPush) {
        await dispararOneSignal(env, `Novo show: ${p.Cidade}`, `${p.Local} em ${String(p.Data).slice(0, 10)} (${status}).`, participantes);
      }
      res = { ok: true, idEvento: id, status, estruturaBateria, mensagem: `Evento salvo na agenda como ${status}.` };
      break;
    }
    case "atualizarEvento": {
      exigirPerfil(u, ["master", "produtor_evento"]);
      if (!p.ID_Evento) return { ok: false, erro: "ID do evento não informado." };
      const participantes = parseParticipantesIDs(p.Participantes_IDs);
      if (!participantes.length) return { ok: false, erro: "Selecione pelo menos 1 usuário participante do evento." };

      const alvo = await db.prepare("SELECT * FROM agenda WHERE id_evento = ?").bind(p.ID_Evento).first();
      if (!alvo) return { ok: false, erro: "Evento não encontrado." };

      const temChaveBat = Object.prototype.hasOwnProperty.call(p, "Estrutura_Bateria");
      const estruturaBateria = temChaveBat
        ? normalizarEstruturaBateria(p.Estrutura_Bateria)
        : normalizarEstruturaBateria(alvo.estrutura_bateria || extrairEstruturaBateriaDeObs(p.Observacoes));

      const status = String(p.Status || "Confirmado");
      await db.prepare(
        `UPDATE agenda SET data = ?, cidade = ?, local = ?, endereco = ?, cep = ?,
         horario_show_acustico = ?, horario_show_banda = ?, horario_inicio_evento = ?,
         cache_total = ?, status = ?, observacoes = ?, participantes_ids = ?, estrutura_bateria = ?
         WHERE id_evento = ?`
      ).bind(
        String(p.Data), String(p.Cidade), String(p.Local), String(p.Endereco || ""), String(p.CEP || ""),
        String(p.Horario_Show_Acustico || ""), String(p.Horario_Show_Banda || ""), String(p.Horario_Inicio_Evento || ""),
        parseNumero(p.Cache_Total, 0), status, String(p.Observacoes || ""), participantes.join(","), estruturaBateria, p.ID_Evento
      ).run();
      res = { ok: true, status, estruturaBateria, mensagem: `Evento atualizado (${status}).` };
      break;
    }
    case "deletarEvento": {
      exigirPerfil(u, ["master", "produtor_evento"]);
      await db.prepare("DELETE FROM agenda WHERE id_evento = ?").bind(p.idEvento).run();
      res = { ok: true, mensagem: "Evento excluído." };
      break;
    }
    case "sugerirEvento": {
      if (!p.Data || !p.Cidade || !p.Local) return { ok: false, erro: "Preencha Data, Cidade e Local." };
      const id = gerarId("SUG");
      await db.prepare(
        `INSERT INTO eventos_sugeridos (id_sugestao, autor_id, autor_nome, data, cidade, local, endereco, cep, horario_inicio, observacoes, status, criado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Adicionado', ?)`
      ).bind(
        id, u.ID, u.Nome, String(p.Data).slice(0, 10), String(p.Cidade).trim(), String(p.Local).trim(),
        String(p.Endereco || "").trim(), String(p.CEP || "").trim(), String(p.Horario_Inicio || "").trim(),
        String(p.Observacoes || "").trim(), Date.now()
      ).run();
      res = { ok: true, idSugestao: id, mensagem: "Evento adicionado à agenda interna!" };
      break;
    }
    case "listarEventosSugeridos": {
      exigirPerfil(u, ["master"]);
      const rows = await db.prepare("SELECT * FROM eventos_sugeridos ORDER BY criado_em DESC").all();
      res = {
        ok: true,
        sugestoes: (rows.results || []).map(s => ({
          ID_Sugestao: s.id_sugestao, Autor_ID: s.autor_id, Autor_Nome: s.autor_nome,
          Data: String(s.data || "").slice(0, 10), Cidade: s.cidade, Local: s.local,
          Endereco: s.endereco, CEP: s.cep, Horario_Inicio: s.horario_inicio,
          Observacoes: s.observacoes, Status: s.status, Criado_Em: formatarDataHoraBR(s.criado_em)
        }))
      };
      break;
    }
    case "atualizarStatusSugestao": {
      exigirPerfil(u, ["master"]);
      const st = String(p.status || "").trim();
      if (!["Adicionado", "Pendente", "Aprovado", "Arquivado"].includes(st)) {
        return { ok: false, erro: "Status inválido." };
      }
      await db.prepare("UPDATE eventos_sugeridos SET status = ? WHERE id_sugestao = ?").bind(st, p.idSugestao).run();
      res = { ok: true, mensagem: `Status atualizado para "${st}".` };
      break;
    }
    case "deletarSugestaoEvento": {
      const alvo = await db.prepare("SELECT autor_id FROM eventos_sugeridos WHERE id_sugestao = ?").bind(p.idSugestao).first();
      if (!alvo) return { ok: false, erro: "Evento não encontrado." };
      if (String(alvo.autor_id) !== String(u.ID)) return { ok: false, erro: "Apenas o autor pode excluir este evento." };
      await db.prepare("DELETE FROM eventos_sugeridos WHERE id_sugestao = ?").bind(p.idSugestao).run();
      res = { ok: true, mensagem: "Evento excluído da agenda." };
      break;
    }
    case "listarEquipes": {
      exigirPerfil(u, PERFIS_EQUIPES);
      const rows = await db.prepare("SELECT * FROM equipes WHERE id_evento = ?").bind(p.idEvento).all();
      res = {
        ok: true,
        equipes: (rows.results || []).map(r => ({
          ID_Evento: r.id_evento, Equipe: String(r.equipe), "Músico_ID": r.musico_id,
          "Horário_Saída": r.horario_saida, "Horário_Montagem_Início": r.horario_montagem_inicio,
          "Horário_Montagem_Fim": r.horario_montagem_fim
        }))
      };
      break;
    }
    case "salvarEquipe": {
      exigirPerfil(u, PERFIS_EQUIPES);
      const num = String(p.equipe || "");
      const lista = Array.isArray(p.usuarios) ? p.usuarios : [];
      if (!["1", "2", "3"].includes(num)) return { ok: false, erro: "Equipe inválida." };
      if (num === "1" && !lista.length) return { ok: false, erro: "A Equipe 1 é obrigatória." };

      const outras = await db.prepare("SELECT equipe, musico_id FROM equipes WHERE id_evento = ? AND equipe != ?")
        .bind(p.idEvento, num).all();
      const conflitos = (outras.results || [])
        .filter(r => lista.includes(r.musico_id))
        .map(r => `${r.musico_id} (já na Equipe ${r.equipe})`);
      if (conflitos.length > 0) {
        return { ok: false, erro: `Conflito de equipe: ${conflitos.join(", ")}` };
      }

      const h = p.horarios || {};
      const stmts = [db.prepare("DELETE FROM equipes WHERE id_evento = ? AND equipe = ?").bind(p.idEvento, num)];
      for (const uid of lista) {
        stmts.push(
          db.prepare("INSERT INTO equipes (id_evento, equipe, musico_id, horario_saida, horario_montagem_inicio, horario_montagem_fim) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(p.idEvento, num, uid, h.saida || "", h.montagemInicio || "", h.montagemFim || "")
        );
      }
      await db.batch(stmts);
      res = { ok: true, mensagem: `Equipe ${num} salva com sucesso.` };
      break;
    }
    case "salvarTodasEquipes": {
      exigirPerfil(u, PERFIS_EQUIPES);
      const ep = p.equipesPayload || {};
      const eq1 = (ep["1"] && ep["1"].usuarios) || [];
      if (!eq1.length) return { ok: false, erro: "A Equipe 1 é obrigatória." };

      const usados = {};
      for (const num of ["1", "2", "3"]) {
        const lista = (ep[num] && ep[num].usuarios) || [];
        for (const uid of lista) {
          if (usados[uid]) {
            return { ok: false, erro: `Usuário duplicado entre Equipe ${usados[uid]} e Equipe ${num}.` };
          }
          usados[uid] = num;
        }
      }

      const stmts = [db.prepare("DELETE FROM equipes WHERE id_evento = ?").bind(p.idEvento)];
      for (const num of ["1", "2", "3"]) {
        const bloco = ep[num] || { usuarios: [], horarios: {} };
        const h = bloco.horarios || {};
        for (const uid of (bloco.usuarios || [])) {
          stmts.push(
            db.prepare("INSERT INTO equipes (id_evento, equipe, musico_id, horario_saida, horario_montagem_inicio, horario_montagem_fim) VALUES (?, ?, ?, ?, ?, ?)")
              .bind(p.idEvento, num, uid, h.saida || "", h.montagemInicio || "", h.montagemFim || "")
          );
        }
      }
      await db.batch(stmts);
      res = { ok: true, mensagem: "Todas as equipes do evento foram salvas." };
      break;
    }
    case "listarUsuariosAtivos": {
      exigirPerfil(u, PERFIS_EQUIPES);
      const rows = await db.prepare("SELECT * FROM usuarios WHERE ativo = 1 ORDER BY nome ASC").all();
      res = { ok: true, usuarios: (rows.results || []).map(sanitizarUsuarioRow) };
      break;
    }
    case "listarTodosUsuarios": {
      exigirPerfil(u, ["master"]);
      const rows = await db.prepare("SELECT * FROM usuarios ORDER BY nome ASC").all();
      res = { ok: true, usuarios: (rows.results || []).map(sanitizarUsuarioRow), perfis: [] };
      break;
    }
    case "cadastrarUsuario": {
      exigirPerfil(u, ["master"]);
      const cpf = limparCPF(p.CPF);
      if (!validarCPF(cpf)) return { ok: false, erro: "CPF inválido." };
      const existe = await db.prepare("SELECT id FROM usuarios WHERE cpf = ?").bind(cpf).first();
      if (existe) return { ok: false, erro: "Já existe um usuário com este CPF." };
      const cfg = await lerConfig(db);
      const senhaPadrao = cfg.SENHA_PADRAO || "reprise123";
      const salt = gerarSalt();
      const hash = `${salt}:${await sha256Hex(salt + senhaPadrao)}`;
      const id = gerarId("USR");
      const nome = String(p.Nome || "").trim();
      const perfil = String(p.Perfil || "musico").trim();
      const inst = String(p.Instrumento || "").trim();
      await db.batch([
        db.prepare(
          `INSERT INTO usuarios (id, nome, cpf, senha_hash, senha_provisoria, perfil, email, telefone, cache_base, ativo, instrumento)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, 1, ?)`
        ).bind(id, nome, cpf, hash, perfil, p.Email || "", p.Telefone || "", parseNumero(p.Cache, 0), inst),
        db.prepare("INSERT INTO contatos (musico_id, nome, telefone, email, emergencia) VALUES (?, ?, ?, ?, ?)")
          .bind(id, nome, p.Telefone || "", p.Email || "", p.Emergencia || "Não informado")
      ]);
      res = { ok: true, idUsuario: id, mensagem: `Usuário "${nome}" cadastrado! Senha inicial: ${senhaPadrao}` };
      break;
    }
    case "alternarStatusUsuario": {
      exigirPerfil(u, ["master"]);
      await db.prepare("UPDATE usuarios SET ativo = ? WHERE id = ?").bind(p.ativo ? 1 : 0, p.musicoID).run();
      res = { ok: true, mensagem: `Usuário ${p.ativo ? "ativado" : "inativado"} com sucesso.` };
      break;
    }
    case "resetarSenhaUsuario": {
      exigirPerfil(u, ["master"]);
      const cfg = await lerConfig(db);
      const senhaPadrao = cfg.SENHA_PADRAO || "reprise123";
      const salt = gerarSalt();
      const hash = `${salt}:${await sha256Hex(salt + senhaPadrao)}`;
      await db.prepare("UPDATE usuarios SET senha_hash = ?, senha_provisoria = 1 WHERE id = ?").bind(hash, p.musicoID).run();
      res = { ok: true, mensagem: `Senha redefinida para "${senhaPadrao}".` };
      break;
    }
    case "listarDespesas": {
      exigirPerfil(u, ["master", "produtor_evento"]);
      const rows = p.idEvento
        ? await db.prepare("SELECT * FROM despesas WHERE id_evento = ?").bind(p.idEvento).all()
        : await db.prepare("SELECT * FROM despesas").all();
      res = {
        ok: true,
        despesas: (rows.results || []).map(d => ({
          ID_Evento: d.id_evento, Gasolina: d.gasolina, "Pedágio": d.pedagio,
          Hotel: d.hotel, Total: d.total, "Observações": d.observacoes
        }))
      };
      break;
    }
    case "consultarDespesasPreview":
    case "calcularDespesas": {
      exigirPerfil(u, ["master", "produtor_evento"]);
      const destinoCEP = String(p.destinoCEP || "").trim();
      if (!destinoCEP) return { ok: false, erro: "Informe o CEP ou endereço de destino." };
      if (action === "calcularDespesas" && !p.idEvento) {
        return { ok: false, erro: "Selecione um evento para salvar." };
      }

      const cfg = await lerConfig(db);
      const veiculos = Array.isArray(p.veiculos) && p.veiculos.length
        ? p.veiculos.slice(0, 3)
        : [{ numero: 1, nome: "Carro 1", origemCEP: p.origemCEP }];
      const carro1 = veiculos[0];
      if (!carro1 || !String(carro1.origemCEP || "").trim()) {
        return { ok: false, erro: "Informe o CEP ou endereço de origem do Carro 1." };
      }

      const cacheRotas = {};
      let totalGas = 0;
      let totalPed = 0;
      const carros = [];
      const linhasObs = [];

      for (let i = 0; i < veiculos.length; i++) {
        const v = veiculos[i];
        const num = Number(v.numero || i + 1);
        const nomeCarro = String(v.nome || `Carro ${num}`).trim();
        const origemBruta = String(v.origemCEP || carro1.origemCEP || "").trim();
        const preco = parseNumero(v.precoCombustivel, parseNumero(cfg.PRECO_GASOLINA, 6.1));
        const consumo = Math.max(1, parseNumero(v.consumoKmL, parseNumero(cfg.CONSUMO_KM_L, 9.5)));

        const chaveRota = `${origemBruta.toLowerCase()}||${destinoCEP.toLowerCase()}`;
        if (!cacheRotas[chaveRota]) {
          cacheRotas[chaveRota] = await calcularRotaEntreLocais(origemBruta, destinoCEP, cfg);
        }
        const rotaInfo = cacheRotas[chaveRota];

        const litros = Number((rotaInfo.distanciaKmIdaVolta / consumo).toFixed(2));
        const gas = Number((litros * preco).toFixed(2));
        const temManual = v.pedagioManual !== undefined && v.pedagioManual !== null && String(v.pedagioManual).trim() !== "" && Number(v.pedagioManual) > 0;
        const ped = temManual
          ? Number(parseNumero(v.pedagioManual, 0).toFixed(2))
          : rotaInfo.infoPedagio.valorIdaVolta;

        totalGas += gas;
        totalPed += ped;

        carros.push({
          numero: num,
          nome: nomeCarro,
          origemEnd: rotaInfo.origemEndereco,
          distanciaIdaVolta: rotaInfo.distanciaKmIdaVolta,
          litros,
          precoCombustivel: preco,
          consumoKmL: consumo,
          gasolina: gas,
          pedagio: ped,
          detalhePedagio: temManual ? "Valor ajustado manualmente" : rotaInfo.infoPedagio.detalhe,
          subtotal: Number((gas + ped).toFixed(2))
        });

        linhasObs.push(
          `${nomeCarro}: ${rotaInfo.distanciaKmIdaVolta} km | ${litros} L x R$ ${preco.toFixed(2)} = R$ ${gas.toFixed(2)} | Pedágio: R$ ${ped.toFixed(2)}`
        );
      }

      totalGas = Number(totalGas.toFixed(2));
      totalPed = Number(totalPed.toFixed(2));
      const hotel = Number(parseNumero(p.hotel, 0).toFixed(2));
      const total = Number((totalGas + totalPed + hotel).toFixed(2));
      const obs = (p.observacoes ? `${String(p.observacoes).trim()} | ` : "") + `${carros.length} carro(s) | ${linhasObs.join(" || ")}`;

      if (action === "calcularDespesas" && p.idEvento) {
        await db.prepare(
          `INSERT INTO despesas (id_evento, gasolina, pedagio, hotel, total, observacoes) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id_evento) DO UPDATE SET gasolina=excluded.gasolina, pedagio=excluded.pedagio, hotel=excluded.hotel, total=excluded.total, observacoes=excluded.observacoes`
        ).bind(p.idEvento, totalGas, totalPed, hotel, total, obs).run();
      }

      res = {
        ok: true,
        despesa: {
          ID_Evento: p.idEvento || "",
          Quantidade_Carros: carros.length,
          Gasolina: totalGas,
          Pedagio: totalPed,
          Hotel: hotel,
          Total: total,
          Observacoes: obs,
          Carros: carros
        }
      };
      break;
    }
    case "consultarRotaReuniao": {
      exigirPerfil(u, PERFIS_REUNIOES);
      const origemCEP = ORIGEM_FIXA_REUNIAO_CEP;
      const cidade = String(p.cidade || "").trim();
      const cep = String(p.cep || "").trim();
      const partesEnd = [p.rua, p.numero, p.bairro, cidade, p.estado, cep, p.pais || "Brasil"].filter(Boolean);
      const destinoBusca = partesEnd.join(", ");

      if (!cidade && !cep) {
        return { ok: false, erro: "Informe a cidade ou o CEP de destino para calcular a rota." };
      }

      const cfg = await lerConfig(db);
      const ehForaBebedouro = cidade && !/bebedouro/i.test(cidade);
      const rotaInfo = await calcularRotaEntreLocais(`${origemCEP}, Bebedouro, SP`, destinoBusca, cfg);
      const pracasIda = Number(rotaInfo.infoPedagio.pracasIda || 0);
      const valorPedagioIdaVolta = Number(rotaInfo.infoPedagio.valorIdaVolta || 0);

      res = {
        ok: true,
        rota: {
          origemCEP,
          origemEndereco: rotaInfo.origemEndereco,
          destino: rotaInfo.destinoEndereco,
          destinoEndereco: rotaInfo.destinoEndereco,
          distanciaKmIda: rotaInfo.distanciaKmIda,
          distanciaKmIdaVolta: rotaInfo.distanciaKmIdaVolta,
          tempoViagemIda: rotaInfo.tempoViagemIda + (ehForaBebedouro ? " (+30min trânsito)" : ""),
          tempoViagemIdaVolta: rotaInfo.tempoViagemIdaVolta,
          temPedagio: Boolean(rotaInfo.infoPedagio.temPedagio),
          qtdPedagiosIda: pracasIda,
          qtdPedagiosIdaVolta: pracasIda * 2,
          valorPedagioIda: Number((valorPedagioIdaVolta / 2).toFixed(2)),
          valorPedagioIdaVolta,
          detalhePedagio: rotaInfo.infoPedagio.detalhe || ""
        }
      };
      break;
    }
    case "salvarReuniao": {
      exigirPerfil(u, PERFIS_REUNIOES);
      await db.prepare("INSERT INTO reunioes (id_evento, data, titulo, conteudo_html, autor, data_criacao) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(p.idEvento || "GERAL", hojeISO_SP(), p.titulo || "Documento", sanitizarHtml(p.html || ""), u.Nome, Date.now()).run();
      res = { ok: true, mensagem: "Documento salvo com sucesso." };
      break;
    }
    case "listarReunioes": {
      exigirPerfil(u, PERFIS_REUNIOES);
      const rows = await db.prepare("SELECT * FROM reunioes ORDER BY data_criacao DESC").all();
      res = {
        ok: true,
        reunioes: (rows.results || []).map(r => ({
          ID_Evento: r.id_evento, Data: r.data, Titulo: r.titulo, Conteudo_HTML: r.conteudo_html, Autor: r.autor
        }))
      };
      break;
    }
    case "listarArquivos": {
      const rows = await db.prepare("SELECT * FROM arquivos ORDER BY data_upload DESC").all();
      res = {
        ok: true,
        arquivos: (rows.results || []).map(a => ({
          ID_Drive: a.id_drive,
          ID_Evento: a.id_evento || "GERAL",
          Nome_Arquivo: a.nome_arquivo,
          URL_Drive: a.url_drive,
          Autor: a.autor,
          Data_Upload: a.data_upload
        }))
      };
      break;
    }
    case "uploadArquivo": {
      exigirPerfil(u, PERFIS_PRODUTORES);
      const nome = String(p.nome || "arquivo").trim();
      const idDrive = gerarId("ARQ");
      const urlDrive = String(p.urlDrive || "").trim();
      await db.prepare(
        `INSERT INTO arquivos (id_drive, id_evento, nome_arquivo, url_drive, autor, data_upload)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(idDrive, p.idEvento || "GERAL", nome, urlDrive, u.Nome, Date.now()).run();
      res = { ok: true, idDrive, mensagem: "Arquivo registrado com sucesso." };
      break;
    }
    case "listarContatos": {
      exigirPerfil(u, ["master", "produtor_evento"]);
      const cRows = await db.prepare("SELECT * FROM contatos ORDER BY nome ASC").all();
      const sRows = u.Perfil === "master" ? await db.prepare("SELECT * FROM subs ORDER BY nome ASC").all() : { results: [] };
      res = {
        ok: true,
        contatos: (cRows.results || []).map(c => ({ "Músico_ID": c.musico_id, Nome: c.nome, Telefone: c.telefone, Email: c.email, "Emergência": c.emergencia })),
        subs: (sRows.results || []).map(s => ({ Nome: s.nome, Instrumento: s.instrumento, Telefone: s.telefone, Email: s.email, Valor_Sugerido: s.valor_sugerido }))
      };
      break;
    }
    case "listarSubs": {
      exigirPerfil(u, ["master"]);
      const sRows = await db.prepare("SELECT * FROM subs ORDER BY nome ASC").all();
      res = { ok: true, subs: (sRows.results || []).map(s => ({ Nome: s.nome, Instrumento: s.instrumento, Telefone: s.telefone, Email: s.email, Valor_Sugerido: s.valor_sugerido })) };
      break;
    }
    case "salvarSub": {
      exigirPerfil(u, ["master"]);
      await db.prepare("INSERT INTO subs (nome, instrumento, telefone, email, valor_sugerido) VALUES (?, ?, ?, ?, ?)")
        .bind(p.Nome, p.Instrumento, p.Telefone || "", p.Email || "", parseNumero(p.Valor_Sugerido, 0)).run();
      res = { ok: true, mensagem: "Substituto cadastrado." };
      break;
    }
    case "salvarCache": {
      exigirPerfil(u, ["master"]);
      const v = parseNumero(p.valor, 0);
      if (p.adicional && p.adicional.instrumento) {
        await db.prepare("INSERT INTO cache_adicionais (id_evento, musico_id, nome_adicional, instrumento, valor) VALUES (?, ?, ?, ?, ?)")
          .bind(p.idEvento, p.musicoID || gerarId("ADD"), p.adicional.nomeAdicional || p.adicional.instrumento, p.adicional.instrumento, v).run();
        res = { ok: true, mensagem: "Cachê adicional lançado." };
      } else {
        await db.prepare("UPDATE usuarios SET cache_base = ? WHERE id = ?").bind(v, p.musicoID).run();
        res = { ok: true, mensagem: "Cachê base atualizado." };
      }
      break;
    }
    case "calcularGanhos": {
      exigirPerfil(u, ["master"]);
      const uRows = await db.prepare("SELECT * FROM usuarios WHERE ativo = 1").all();
      const eRows = await db.prepare("SELECT * FROM agenda WHERE LOWER(status) != 'cancelado'").all();
      const eqRows = await db.prepare("SELECT * FROM equipes").all();
      const aRows = await db.prepare("SELECT * FROM cache_adicionais").all();
      const dRows = await db.prepare("SELECT * FROM despesas").all();
      const mapaU = Object.fromEntries((uRows.results || []).map(x => [x.id, x]));
      const despMap = Object.fromEntries((dRows.results || []).map(x => [x.id_evento, x]));
      const porMusico = {};
      const porEvento = [];
      for (const ev of (eRows.results || [])) {
        const membros = (eqRows.results || []).filter(eq => eq.id_evento === ev.id_evento);
        const vistos = new Set();
        let totalFixos = 0;
        for (const m of membros) {
          if (vistos.has(m.musico_id) || !mapaU[m.musico_id]) continue;
          vistos.add(m.musico_id);
          const usr = mapaU[m.musico_id];
          const val = parseNumero(usr.cache_base, 0);
          totalFixos += val;
          if (!porMusico[m.musico_id]) porMusico[m.musico_id] = { ID: m.musico_id, Nome: usr.nome, Perfil: usr.perfil, Shows: 0, CacheBase: val, Total: 0 };
          porMusico[m.musico_id].Shows += 1;
          porMusico[m.musico_id].Total += val;
        }
        const adds = (aRows.results || []).filter(a => a.id_evento === ev.id_evento);
        const totalAdds = adds.reduce((s, a) => s + parseNumero(a.valor, 0), 0);
        const totalDesp = parseNumero(despMap[ev.id_evento]?.total, 0);
        const bruto = parseNumero(ev.cache_total, 0);
        porEvento.push({
          ID_Evento: ev.id_evento, Data: ev.data, Local: `${ev.local} (${ev.cidade})`,
          Cache_Bruto: bruto, Total_Fixos: totalFixos, Total_Adicionais: totalAdds, Total_Despesas: totalDesp,
          Saldo_Liquido: Number((bruto - totalFixos - totalAdds - totalDesp).toFixed(2))
        });
      }
      res = { ok: true, porMusico: Object.values(porMusico), porEvento };
      break;
    }
    case "listarEventosUsuarioPagamento": {
      exigirPerfil(u, ["master"]);
      const usr = await db.prepare("SELECT * FROM usuarios WHERE id = ?").bind(p.musicoID).first();
      if (!usr) return { ok: false, erro: "Usuário não encontrado." };
      const eRows = await db.prepare("SELECT * FROM agenda WHERE LOWER(status) != 'cancelado' ORDER BY data ASC").all();
      const eventos = (eRows.results || [])
        .filter(ev => parseParticipantesIDs(ev.participantes_ids).includes(String(p.musicoID)))
        .map(ev => ({ ID_Evento: ev.id_evento, Data: ev.data, Cidade: ev.cidade, Local: ev.local, Status: ev.status, Valor_Sugerido: parseNumero(usr.cache_base, 0), Ja_Pago: false }));
      res = { ok: true, eventos };
      break;
    }
    case "registrarPagamento": {
      exigirPerfil(u, ["master"]);
      const usr = await db.prepare("SELECT * FROM usuarios WHERE id = ?").bind(p.musicoID).first();
      if (!usr) return { ok: false, erro: "Músico não encontrado." };
      const idPag = gerarId("PAG");
      const evs = Array.isArray(p.eventos) ? p.eventos : [];
      const valorTotal = parseNumero(p.valorTotal, 0);
      await db.prepare(
        `INSERT INTO pagamentos (id_pagamento, musico_id, musico_nome, eventos_ids, eventos_json, valor_total, status, nome_comprovante, url_drive, id_drive, observacoes, data_envio, autor, visto_em)
         VALUES (?, ?, ?, ?, ?, ?, 'Pago', ?, ?, '', ?, ?, ?, 0)`
      ).bind(
        idPag, usr.id, usr.nome, evs.map(e => e.ID_Evento).join(","), JSON.stringify(evs),
        valorTotal, p.nomeArquivo || "", "", p.observacoes || "", Date.now(), u.Nome
      ).run();
      await dispararOneSignal(env, "Pagamento confirmado", `Valor: R$ ${valorTotal.toFixed(2).replace(".", ",")}.`, [usr.id]);
      res = { ok: true, idPagamento: idPag, mensagem: `Pagamento registrado para ${usr.nome}!` };
      break;
    }
    case "anexarComprovantePagamento": {
      exigirPerfil(u, ["master"]);
      await db.prepare("UPDATE pagamentos SET nome_comprovante = ?, data_envio = ?, visto_em = 0 WHERE id_pagamento = ?")
        .bind(p.nomeArquivo || "comprovante", Date.now(), p.idPagamento).run();
      await db.prepare("DELETE FROM vistos WHERE chave_item = ?").bind(`PAGAMENTO::${p.idPagamento}`).run();
      res = { ok: true, mensagem: "Comprovante anexado!" };
      break;
    }
    case "listarPagamentos": {
      const boot = await obterBootstrap(db, u);
      res = { ok: true, pagamentos: boot.pagamentos };
      break;
    }
    case "deletarPagamento": {
      exigirPerfil(u, ["master"]);
      await db.batch([
        db.prepare("DELETE FROM pagamentos WHERE id_pagamento = ?").bind(p.idPagamento),
        db.prepare("DELETE FROM vistos WHERE chave_item = ?").bind(`PAGAMENTO::${p.idPagamento}`)
      ]);
      res = { ok: true, mensagem: "Pagamento excluído." };
      break;
    }
    case "registrarVisto": {
      const tipo = String(p.tipo || "").toUpperCase();
      const idItem = String(p.idItem || "").trim();
      const chave = `${tipo}::${idItem}`;
      const agora = Date.now();
      await db.prepare(
        `INSERT INTO vistos (chave_item, tipo, id_item, usuario_id, usuario_nome, visto_em) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(chave_item, usuario_id) DO NOTHING`
      ).bind(chave, tipo, idItem, u.ID, u.Nome, agora).run();
      if (tipo === "PAGAMENTO") {
        await db.prepare("UPDATE pagamentos SET visto_em = ? WHERE id_pagamento = ? AND musico_id = ?").bind(agora, idItem, u.ID).run();
      }
      res = { ok: true, visto: { Chave_Item: chave, Tipo: tipo, ID_Item: idItem, Usuario_ID: u.ID, Usuario_Nome: u.Nome, Visto_Em: formatarDataHoraBR(agora) }, mensagem: "Visto registrado!" };
      break;
    }
    case "listarVistos": {
      const boot = await obterBootstrap(db, u);
      res = { ok: true, vistos: boot.vistos };
      break;
    }
    case "enviarComunicado": {
      exigirPerfil(u, PERFIS_COMUNICADOS);
      const id = gerarId("COM");
      await db.prepare("INSERT INTO comunicados (id_comunicado, id_evento, titulo, mensagem, autor, data_envio) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(id, p.idEvento || "GERAL", p.titulo, p.mensagem, u.Nome, Date.now()).run();
      await dispararOneSignal(env, `Comunicado: ${p.titulo}`, `${p.mensagem} — ${u.Nome}`);
      res = { ok: true, idComunicado: id, mensagem: "Comunicado publicado!" };
      break;
    }
    case "listarComunicados": {
      const boot = await obterBootstrap(db, u);
      res = { ok: true, comunicados: boot.comunicados };
      break;
    }
    case "deletarComunicado": {
      exigirPerfil(u, PERFIS_COMUNICADOS);
      await db.prepare("DELETE FROM comunicados WHERE id_comunicado = ?").bind(p.idComunicado).run();
      res = { ok: true, mensagem: "Comunicado excluído." };
      break;
    }
    case "listarMesasSom":
    case "listarCanaisSom": {
      const rows = await db.prepare("SELECT * FROM mesas_som ORDER BY nome_mesa ASC").all();
      const lista = rows.results || [];
      const alvo = p.nomeMesa ? lista.find(m => m.nome_mesa === p.nomeMesa) : lista[0];
      res = {
        ok: true,
        mesas: lista.map(m => m.nome_mesa),
        mesasInfo: lista.map(m => ({ Nome_Mesa: m.nome_mesa, Atualizado_Em: formatarDataHoraBR(m.atualizado_em), Cena_Nome: m.cena_nome, Cena_URL: m.cena_url })),
        mesaAtual: alvo ? alvo.nome_mesa : "PreSonus StudioLive 32R",
        cenaAtual: alvo ? { Nome_Mesa: alvo.nome_mesa, Cena_Nome: alvo.cena_nome, Cena_URL: alvo.cena_url } : null,
        canais: alvo ? JSON.parse(alvo.canais_json || "[]") : [],
        retornos: alvo ? JSON.parse(alvo.retornos_json || "[]") : []
      };
      break;
    }
    case "salvarMesaSomCompleta": {
      exigirPerfil(u, ["master", "tecnico_som"]);
      const nome = String(p.nomeMesa || "").trim();
      await db.prepare(
        `INSERT INTO mesas_som (nome_mesa, canais_json, retornos_json, atualizado_em, cena_nome, cena_url, cena_id_drive, cena_data)
         VALUES (?, ?, ?, ?, ?, '', '', 0)
         ON CONFLICT(nome_mesa) DO UPDATE SET canais_json=excluded.canais_json, retornos_json=excluded.retornos_json, atualizado_em=excluded.atualizado_em,
         cena_nome=CASE WHEN excluded.cena_nome != '' THEN excluded.cena_nome ELSE mesas_som.cena_nome END`
      ).bind(nome, JSON.stringify(p.canais || []), JSON.stringify(p.retornos || []), Date.now(), p.cenaNome || "").run();
      res = { ok: true, mesaAtual: nome, mensagem: `Mesa "${nome}" salva com sucesso!` };
      break;
    }
    case "uploadCenaMesaSom": {
      exigirPerfil(u, ["master", "tecnico_som"]);
      const nomeMesa = String(p.nomeMesa || "PreSonus StudioLive 32R").trim();
      const cenaNome = String(p.cenaNome || "cena").trim();
      const agora = Date.now();
      await db.prepare(
        `INSERT INTO mesas_som (nome_mesa, canais_json, retornos_json, atualizado_em, cena_nome, cena_url, cena_id_drive, cena_data)
         VALUES (?, '[]', '[]', ?, ?, '', '', ?)
         ON CONFLICT(nome_mesa) DO UPDATE SET cena_nome = excluded.cena_nome, cena_data = excluded.cena_data, atualizado_em = excluded.atualizado_em`
      ).bind(nomeMesa, agora, cenaNome, agora).run();
      res = { ok: true, mensagem: `Cena "${cenaNome}" vinculada à mesa ${nomeMesa}.` };
      break;
    }
    case "salvarCanalSom":
    case "salvarRetornoSom": {
      exigirPerfil(u, ["master", "tecnico_som"]);
      const nome = String(p.nomeMesa || "PreSonus StudioLive 32R").trim();
      const mesa = await db.prepare("SELECT * FROM mesas_som WHERE nome_mesa = ?").bind(nome).first();
      if (mesa) {
        if (action === "salvarCanalSom") {
          const canais = JSON.parse(mesa.canais_json || "[]");
          const ch = canais.find(c => String(c["Canal#"]) === String(p.canal));
          if (ch) { ch.Instrumento = p.instrumento || ""; ch.Tipo_Cabo = p.cabo || "XLR"; ch["Observação"] = p.obs || ""; }
          await db.prepare("UPDATE mesas_som SET canais_json = ?, atualizado_em = ? WHERE nome_mesa = ?").bind(JSON.stringify(canais), Date.now(), nome).run();
        } else {
          const rets = JSON.parse(mesa.retornos_json || "[]");
          const rt = rets.find(r => String(r["Saída#"]) === String(p.saida));
          if (rt) { rt["Destinatário"] = p.destinatario || ""; rt.Instrumento = p.instrumento || ""; rt.Cabo = p.cabo || "XLR"; }
          await db.prepare("UPDATE mesas_som SET retornos_json = ?, atualizado_em = ? WHERE nome_mesa = ?").bind(JSON.stringify(rets), Date.now(), nome).run();
        }
      }
      res = { ok: true, mensagem: "Salvo com sucesso." };
      break;
    }
    case "carregarMapaLuz": {
      const row = await db.prepare("SELECT itens_json FROM mapas_luz WHERE id_evento = ?").bind(p.idEvento || "GERAL").first();
      res = { ok: true, itens: row ? JSON.parse(row.itens_json || "[]") : [] };
      break;
    }
    case "salvarMapaLuz": {
      exigirPerfil(u, ["master", "tecnico_luz"]);
      const jsonStr = typeof p.itensJson === "string" ? p.itensJson : JSON.stringify(p.itensJson || []);
      await db.prepare("INSERT INTO mapas_luz (id_evento, itens_json) VALUES (?, ?) ON CONFLICT(id_evento) DO UPDATE SET itens_json = excluded.itens_json")
        .bind(p.idEvento || "GERAL", jsonStr).run();
      res = { ok: true, mensagem: "Mapa de iluminação salvo." };
      break;
    }
    case "listarCenasLuz": {
      const rows = await db.prepare("SELECT * FROM cenas_luz ORDER BY cena_data DESC").all();
      res = {
        ok: true,
        cenas: (rows.results || []).map(c => ({
          ID_Cena: c.id_cena, ID_Evento: c.id_evento, Nome_Mesa: c.nome_mesa,
          Cena_Nome: c.cena_nome, Cena_URL: c.cena_url, Cena_Data: formatarDataHoraBR(c.cena_data), Autor: c.autor
        }))
      };
      break;
    }
    case "salvarCenaMesaLuz": {
      exigirPerfil(u, ["master", "tecnico_luz"]);
      const id = p.idCena || gerarId("LUZMESA");
      await db.prepare(
        `INSERT INTO cenas_luz (id_cena, id_evento, nome_mesa, cena_nome, cena_url, cena_id_drive, cena_data, autor)
         VALUES (?, ?, ?, ?, '', '', ?, ?)
         ON CONFLICT(id_cena) DO UPDATE SET id_evento=excluded.id_evento, nome_mesa=excluded.nome_mesa,
         cena_nome=CASE WHEN excluded.cena_nome != '' THEN excluded.cena_nome ELSE cenas_luz.cena_nome END,
         cena_data=excluded.cena_data, autor=excluded.autor`
      ).bind(id, p.idEvento || "GERAL", p.nomeMesa, p.cenaNome || "", Date.now(), u.Nome).run();
      res = { ok: true, idCena: id, mensagem: "Mesa de luz salva!" };
      break;
    }
    case "uploadCenaMesaLuz": {
      exigirPerfil(u, ["master", "tecnico_luz"]);
      const idCena = String(p.idCena || gerarId("LUZMESA")).trim();
      const nomeMesa = String(p.nomeMesa || "Console de Luz").trim();
      const cenaNome = String(p.cenaNome || "cena").trim();
      await db.prepare(
        `INSERT INTO cenas_luz (id_cena, id_evento, nome_mesa, cena_nome, cena_url, cena_id_drive, cena_data, autor)
         VALUES (?, ?, ?, ?, '', '', ?, ?)
         ON CONFLICT(id_cena) DO UPDATE SET cena_nome = excluded.cena_nome, cena_data = excluded.cena_data, autor = excluded.autor`
      ).bind(idCena, p.idEvento || "GERAL", nomeMesa, cenaNome, Date.now(), u.Nome).run();
      res = { ok: true, idCena, mensagem: `Cena "${cenaNome}" vinculada ao console.` };
      break;
    }
    case "deletarCenaMesaLuz": {
      exigirPerfil(u, ["master", "tecnico_luz"]);
      await db.prepare("DELETE FROM cenas_luz WHERE id_cena = ?").bind(p.idCena).run();
      res = { ok: true, mensagem: "Mesa de luz removida." };
      break;
    }
    case "salvarConfig": {
      exigirPerfil(u, ["master"]);
      const stmts = Object.entries(p || {}).map(([k, v]) =>
        db.prepare("INSERT INTO config (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor")
          .bind(k, String(v ?? ""))
      );
      if (stmts.length) await db.batch(stmts);
      res = { ok: true, config: await lerConfig(db), mensagem: "Configurações atualizadas." };
      break;
    }
    default:
      return { ok: false, erro: `Ação desconhecida: ${action}` };
  }

  if (res && res.ok && INVALIDACAO_ABAS_POR_ACAO[action]) {
    res.sync = await marcarSyncAbas(db, INVALIDACAO_ABAS_POR_ACAO[action]);
  }
  return res;
}

/* ============================================================================
- ROTA /ics (CALENDÁRIO APPLE / OUTLOOK)
- ============================================================================ */

function responderICS(url) {
  const p = url.searchParams;
  const start = String(p.get("start") || "").trim();
  const end = String(p.get("end") || "").trim();
  if (!/^\d{8}T\d{6}Z$/.test(start) || !/^\d{8}T\d{6}Z$/.test(end)) {
    return new Response("Parâmetros de data inválidos para o evento.", {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8", ...CORS_HEADERS }
    });
  }

  const escIcs = txt => String(txt || "")
    .replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

  const title = String(p.get("title") || "Evento Banda Reprise").slice(0, 200);
  const loc = String(p.get("loc") || "").slice(0, 300);
  const desc = String(p.get("desc") || "").slice(0, 1500);
  const uid = String(p.get("uid") || Date.now()).replace(/[^a-zA-Z0-9_.-]/g, "") || String(Date.now());
  const status = String(p.get("status") || "").toUpperCase() === "CANCELLED" ? "CANCELLED" : "CONFIRMED";
  const fileBase = String(p.get("file") || "evento_banda_reprise").replace(/\.ics$/i, "").replace(/[^a-zA-Z0-9_-]/g, "_") || "evento_banda_reprise";
  const dtStamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");

  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//WebAppReprise//Agenda//PT", "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT", `UID:${uid}@webappreprise`, `DTSTAMP:${dtStamp}`, `DTSTART:${start}`, `DTEND:${end}`,
    `STATUS:${status}`, `SUMMARY:${escIcs(title)}`, `LOCATION:${escIcs(loc)}`, `DESCRIPTION:${escIcs(desc)}`,
    "BEGIN:VALARM", "TRIGGER:-P7D", "ACTION:DISPLAY", `DESCRIPTION:${escIcs("Falta 1 semana: " + title)}`, "END:VALARM",
    "BEGIN:VALARM", "TRIGGER:-P3D", "ACTION:DISPLAY", `DESCRIPTION:${escIcs("Faltam 3 dias: " + title)}`, "END:VALARM",
    "BEGIN:VALARM", "TRIGGER:-PT3H", "ACTION:DISPLAY", `DESCRIPTION:${escIcs("Faltam 3 horas: " + title)}`, "END:VALARM",
    "END:VEVENT", "END:VCALENDAR"
  ].join("\r\n") + "\r\n";

  return new Response(ics, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileBase}.ics"`,
      ...CORS_HEADERS
    }
  });
}

/* ============================================================================
- GATILHOS AUTOMÁTICOS (CLOUDFLARE CRON TRIGGERS)
- ============================================================================ */

async function executarLembretesScheduled(env) {
  const db = env.DB;
  await garantirSchemaBase(db);

  const agora = new Date();
  const agoraMs = agora.getTime();
  const partesSP = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE_SP,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(agora);

  const mapa = {};
  for (const pt of partesSP) mapa[pt.type] = pt.value;
  const hojeISO = `${mapa.year}-${mapa.month}-${mapa.day}`;
  const horaAtualNum = Number(mapa.hour || 0);
  const ehQuarta = String(mapa.weekday || "").toLowerCase().startsWith("wed");

  // 1) Resumo semanal toda quarta-feira por volta das 14h (SP)
  if (ehQuarta && horaAtualNum === 14) {
    const chaveSem = `SEMANA_QUA::${hojeISO}`;
    const jaSem = await db.prepare("SELECT chave FROM push_lembretes WHERE chave = ?").bind(chaveSem).first();
    if (!jaSem) {
      const dtBase = new Date(`${hojeISO}T12:00:00-03:00`);
      const dtDom = new Date(dtBase.getTime() + 4 * 86400000);
      const domISO = dtDom.toISOString().slice(0, 10);

      const evRows = await db.prepare(
        "SELECT * FROM agenda WHERE LOWER(status) = 'confirmado' AND data >= ? AND data <= ? ORDER BY data ASC"
      ).bind(hojeISO, domISO).all();

      const lista = evRows.results || [];
      if (lista.length > 0) {
        const linhas = lista.map(ev => {
          const d = String(ev.data || "").slice(5, 10).split("-").reverse().join("/");
          const hShow = ev.horario_show_banda || ev.horario_show_acustico || "";
          return `• ${d} — ${ev.local} (${ev.cidade})${hShow ? " • " + hShow : ""}`;
        });
        const resPush = await dispararOneSignal(
          env,
          `Agenda da semana (${lista.length} ${lista.length === 1 ? "show" : "shows"}) — Banda Reprise`,
          linhas.join("\n")
        );
        if (resPush && resPush.ok) {
          await db.prepare("INSERT OR REPLACE INTO push_lembretes (chave, enviado_em) VALUES (?, ?)").bind(chaveSem, agoraMs).run();
        }
      }
    }
  }

  // 2) Lembrete 5h antes do evento (todos) e 3h antes da saída (Equipe 1)
  const dtAmanhã = new Date(new Date(`${hojeISO}T12:00:00-03:00`).getTime() + 2 * 86400000).toISOString().slice(0, 10);
  const dtOntem = new Date(new Date(`${hojeISO}T12:00:00-03:00`).getTime() - 86400000).toISOString().slice(0, 10);

  const evsProximos = await db.prepare(
    "SELECT * FROM agenda WHERE LOWER(status) = 'confirmado' AND data >= ? AND data <= ?"
  ).bind(dtOntem, dtAmanhã).all();

  const eq1Rows = await db.prepare("SELECT * FROM equipes WHERE equipe = '1'").all();
  const eq1PorEvento = {};
  for (const eq of (eq1Rows.results || [])) {
    const h = String(eq.horario_saida || "").trim();
    if (!h) continue;
    if (!eq1PorEvento[eq.id_evento]) eq1PorEvento[eq.id_evento] = {};
    if (!eq1PorEvento[eq.id_evento][h]) eq1PorEvento[eq.id_evento][h] = [];
    eq1PorEvento[eq.id_evento][h].push(eq.musico_id);
  }

  for (const ev of (evsProximos.results || [])) {
    const dataISO = String(ev.data || "").slice(0, 10);
    const hRef = ev.horario_inicio_evento || ev.horario_show_banda || ev.horario_show_acustico || "";
    const mRef = String(hRef).match(/^(\d{1,2}):(\d{2})/);
    const dtEvento = mRef ? new Date(`${dataISO}T${mRef[1].padStart(2, "0")}:${mRef[2]}:00-03:00`) : null;

    if (dtEvento) {
      const diffMin = (dtEvento.getTime() - agoraMs) / 60000;
      if (diffMin >= 270 && diffMin <= 305) {
        const chave5h = `EVT5H::${ev.id_evento}::${dataISO}`;
        const ja5h = await db.prepare("SELECT chave FROM push_lembretes WHERE chave = ?").bind(chave5h).first();
        if (!ja5h) {
          const r5 = await dispararOneSignal(
            env,
            `Show em 5h — ${ev.cidade || ev.local}`,
            `${ev.local} (${ev.cidade}) às ${hRef}.`
          );
          if (r5 && r5.ok) {
            await db.prepare("INSERT OR REPLACE INTO push_lembretes (chave, enviado_em) VALUES (?, ?)").bind(chave5h, agoraMs).run();
          }
        }
      }
    }

    const gruposEq1 = eq1PorEvento[ev.id_evento];
    if (gruposEq1) {
      for (const [horaSaida, idsEq1] of Object.entries(gruposEq1)) {
        const mS = horaSaida.match(/^(\d{1,2}):(\d{2})/);
        if (!mS || !idsEq1.length) continue;
        let dtSaida = new Date(`${dataISO}T${mS[1].padStart(2, "0")}:${mS[2]}:00-03:00`);
        if (dtEvento && dtSaida.getTime() > dtEvento.getTime()) {
          dtSaida = new Date(dtSaida.getTime() - 86400000);
        }
        const diffSaida = (dtSaida.getTime() - agoraMs) / 60000;
        if (diffSaida >= 150 && diffSaida <= 185) {
          const chave3h = `EQ1_3H::${ev.id_evento}::${horaSaida}`;
          const ja3h = await db.prepare("SELECT chave FROM push_lembretes WHERE chave = ?").bind(chave3h).first();
          if (!ja3h) {
            const r3 = await dispararOneSignal(
              env,
              `Saída em 3h (Equipe 1) — ${ev.cidade || ev.local}`,
              `Saída às ${horaSaida} | ${ev.local} (${ev.cidade}).`,
              idsEq1
            );
            if (r3 && r3.ok) {
              await db.prepare("INSERT OR REPLACE INTO push_lembretes (chave, enviado_em) VALUES (?, ?)").bind(chave3h, agoraMs).run();
            }
          }
        }
      }
    }
  }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/ics") {
      return responderICS(url);
    }

    if (request.method === "POST" && url.pathname === "/api") {
      try {
        const body = await request.json();
        const res = await rotearAcao(env, body.action, body.token || "", body.data || {});
        return jsonResp(res, res && res.sessaoExpirada ? 401 : 200);
      } catch (err) {
        return jsonResp({ ok: false, erro: err.message || "Erro interno no Worker." }, 500);
      }
    }

    return jsonResp({ ok: true, servico: "Banda Reprise D1 API", rotas: ["/api", "/ics"] });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(executarLembretesScheduled(env));
  }
};
