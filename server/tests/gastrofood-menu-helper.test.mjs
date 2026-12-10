import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GASTROFOOD_CHATBOT_CRM_ORIGIN,
  ZERO_UUID,
  normalizeSearchText,
  extractValidGastrofoodUuid,
  formatBracedGastrofoodUuid,
  normalizeGastrofoodPaymentMethod,
  parseGastrofoodStepsResponse,
  shouldKeepCatalogGroup,
  shouldKeepCatalogProduct,
  filterGastrofoodCatalog,
  computeProductMinDisplayPrice,
  searchCatalogAndSubitems,
  formatStepsForAITool,
  computeStepOptionsPricingAndBuildCustomItems,
  resolveAndNormalizeGastrofoodOrder,
  buildOfficialGastrofoodFinalizePayload,
  sanitizeOfficialGastrofoodFinalizePayload,
  toSafeGastrofoodNumber
} from '../src/automation-worker/gastrofood-menu-helper.js';

const UUID_V4_LIKE_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const OMELETE_ID = '2D2A08A5-6CB1-4609-A63F-06B28BCD9253';
const PASSO_ACOMP_ID = '62ADA351-C2C3-4A2F-9F14-A6AC19EB4899';
const PASSO_DESCARTAVEIS_ID = '4ED36E37-7548-4FE5-9DF9-1FF96E173330';

const REFRI_350_ID = 'C6D78813-1609-429D-82CB-C97664538B25';
const REFRI_600_ID = '9D6049BE-16B3-4562-82EC-999D51567FEB';
const REFRI_2L_ID = 'EC2996FD-0507-474A-A8A2-AF1060EA74AF';
const DUMMY_COCA_ID = '32E74CDD-DABB-4E22-9676-E8F22ACFAFD6';

const BURGUER_PLUS_STORE_ID = '6D0187D9-E905-4479-AB15-B908F0222607';
const CLEBER_CUSTOMER_ID = 'AEDB4F6F-7AD0-4E50-8C50-D84D9A2CDFFA';
const COMBO_GROUP_ID = 'A1B2C3D4-E5F6-4789-ABCD-111122223333';
const COMBO_BURGUER_ID = '162818EA-878A-4DAD-BC7D-19A6698955EA';

function buildOmeleteApiFixture() {
  return {
    result: true,
    product: {
      IdProduto: OMELETE_ID,
      Codigo: '610',
      CodigoPdv: '000206',
      Descricao: 'OMELETE',
      Status: 1,
      MostrarDelivery: true,
      ListaPreco: [{ IdPreco: 'p1', Preco: 28, Modulo: 0 }]
    },
    passos: [
      {
        IdProdutoPassos: PASSO_ACOMP_ID,
        NumeroPasso: 1,
        SubTitulo: 'Escolha até 3 acompanhamentos',
        Pergunta: '',
        QtdMin: 0,
        QtdMax: 8,
        QtdFree: 3,
        TipoCalcCustom: 0,
        Obrigatoriedade: false,
        PassoAdicionais: false,
        Status: 1,
        FkGrupo: { IdGrupo: '88888888-8888-4888-8888-888888888881', Descricao: 'Acompanhamento Almoco', TipoGrupo: 2, Status: 1 },
        ListaProdutos: [
          {
            IdProduto: '11111111-1111-4111-8111-111111111085',
            Codigo: '1085',
            CodigoPdv: 'C021',
            Descricao: 'Arroz Branco',
            Status: 1,
            ListaPreco: [{ Preco: 6 }]
          },
          {
            IdProduto: '11111111-1111-4111-8111-111111111087',
            Codigo: '1087',
            CodigoPdv: 'C022',
            Descricao: 'Feijão',
            Status: 1,
            ListaPreco: [{ Preco: 6 }]
          },
          {
            IdProduto: '37A0CA51-CB1B-4E37-B8BC-1D0C602824D3',
            Codigo: '1795',
            CodigoPdv: 'C0023',
            Descricao: 'Purê',
            Status: 1,
            ListaPreco: [{ Preco: 6 }]
          },
          {
            IdProduto: '11111111-1111-4111-8111-111111111099',
            Codigo: '1099',
            CodigoPdv: 'C025',
            Descricao: 'Batata Frita',
            Status: 1,
            ListaPreco: [{ Preco: 6 }]
          },
          {
            IdProduto: '11111111-1111-4111-8111-111111111999',
            Codigo: '1999',
            CodigoPdv: 'C999',
            Descricao: '   ',
            Status: 1,
            ListaPreco: [{ Preco: 6 }]
          },
          {
            IdProduto: '11111111-1111-4111-8111-111111111998',
            Codigo: '1998',
            CodigoPdv: 'C998',
            Descricao: 'Item Inativo Status 0',
            Status: 0,
            ListaPreco: [{ Preco: 6 }]
          },
          {
            IdProduto: '11111111-1111-4111-8111-111111111997',
            Codigo: '1997',
            CodigoPdv: 'C997',
            Descricao: 'Item Pausado Status 3',
            Status: 3,
            ListaPreco: [{ Preco: 6 }]
          }
        ]
      },
      {
        IdProdutoPassos: PASSO_DESCARTAVEIS_ID,
        NumeroPasso: 2,
        SubTitulo: 'Deseja descartáveis?',
        Pergunta: '',
        QtdMin: 1,
        QtdMax: 1,
        QtdFree: 0,
        TipoCalcCustom: 0,
        Obrigatoriedade: true,
        PassoAdicionais: false,
        Status: 1,
        FkGrupo: { IdGrupo: '88888888-8888-4888-8888-888888888882', Descricao: 'Descartaveis', TipoGrupo: 2, Status: 1 },
        ListaProdutos: [
          {
            IdProduto: '22222222-2222-4222-8222-222222221884',
            Codigo: '1884',
            CodigoPdv: 'C',
            Descricao: 'Sim.',
            Status: 1,
            ListaPreco: [{ Preco: 0.5 }]
          },
          {
            IdProduto: '22222222-2222-4222-8222-222222221885',
            Codigo: '1885',
            CodigoPdv: 'C',
            Descricao: 'Não.',
            Status: 1,
            ListaPreco: [{ Preco: 0 }]
          }
        ]
      }
    ]
  };
}

function buildDrinkStepsFixtures() {
  const s350 = parseGastrofoodStepsResponse({
    product: { IdProduto: REFRI_350_ID, Codigo: '328', CodigoPdv: '57', Descricao: 'Refrigerante 350 ml', ListaPreco: [{ Preco: 7 }] },
    passos: [
      {
        IdProdutoPassos: '21036CA2-C81F-4CA7-BD5B-5C49B5538226',
        NumeroPasso: 1,
        SubTitulo: 'Refrigerante 350ml',
        Pergunta: '',
        QtdMin: 1,
        QtdMax: 10,
        QtdFree: 1,
        TipoCalcCustom: 0,
        Obrigatoriedade: true,
        ListaProdutos: [
          { IdProduto: 'CCDF951E-41AB-4902-A891-30F8870239DE', Codigo: '1090', CodigoPdv: 'CP000056', Descricao: 'Coca Cola', Status: 1, ListaPreco: [{ Preco: 7 }] },
          { IdProduto: '270744BC-0EFD-4E25-8499-8FCEB6C8EFEB', Codigo: '1091', CodigoPdv: 'CP000209', Descricao: 'Coca Cola Zero', Status: 1, ListaPreco: [{ Preco: 7 }] },
          { IdProduto: '1C092649-9240-4CE1-B3CA-373FDEBB9D4D', Codigo: '1092', CodigoPdv: 'CP000006', Descricao: 'Guaraná', Status: 1, ListaPreco: [{ Preco: 7 }] }
        ]
      }
    ]
  }, REFRI_350_ID).passos;

  const s600 = parseGastrofoodStepsResponse({
    product: { IdProduto: REFRI_600_ID, Codigo: '1102', CodigoPdv: '91', Descricao: 'Refrigerante 600 ml', ListaPreco: [{ Preco: 0 }] },
    passos: [
      {
        IdProdutoPassos: '809D99C6-2F6F-41DB-AF77-A4CE8F3334EC',
        NumeroPasso: 1,
        SubTitulo: 'Escolha',
        Pergunta: '',
        QtdMin: 1,
        QtdMax: 5,
        QtdFree: 0,
        TipoCalcCustom: 0,
        Obrigatoriedade: false,
        ListaProdutos: [
          { IdProduto: '0AC684E1-3283-4D90-87CB-0BBD43DC3F45', Codigo: '1743', CodigoPdv: 'CP000061', Descricao: 'GUARANA 600 ML', Status: 1, ListaPreco: [{ Preco: 9 }] },
          { IdProduto: '0DCC5184-2B7C-4302-AC0C-D81930E63B42', Codigo: '1744', CodigoPdv: 'CP000091', Descricao: 'COCA COLA 600 ML', Status: 1, ListaPreco: [{ Preco: 9 }] }
        ]
      },
      {
        IdProdutoPassos: '72D8C791-439A-4CFB-AAC5-17CB28F67D21',
        NumeroPasso: 2,
        SubTitulo: 'Deseja Copo ou Gelo?',
        Pergunta: '',
        QtdMin: 0,
        QtdMax: 3,
        QtdFree: 0,
        TipoCalcCustom: 0,
        Obrigatoriedade: false,
        ListaProdutos: [
          { IdProduto: 'CA111C68-31B1-4625-BD9F-B6116A5B664A', Codigo: '1759', CodigoPdv: 'C', Descricao: '1 COPO', Status: 1, ListaPreco: [{ Preco: 0 }] }
        ]
      }
    ]
  }, REFRI_600_ID).passos;

  const s2L = parseGastrofoodStepsResponse({
    product: { IdProduto: REFRI_2L_ID, Codigo: '895', CodigoPdv: '8', Descricao: 'Refrigerante 2 L', ListaPreco: [{ Preco: 0 }] },
    passos: [
      {
        IdProdutoPassos: '3EE99614-6D9C-4290-B1DD-06879DD200E9',
        NumeroPasso: 1,
        SubTitulo: 'Escolha',
        Pergunta: '',
        QtdMin: 1,
        QtdMax: 5,
        QtdFree: 0,
        TipoCalcCustom: 0,
        Obrigatoriedade: false,
        ListaProdutos: [
          { IdProduto: '8FCEBCF0-68AC-48FD-B3A0-83E49F7D7D08', Codigo: '1745', CodigoPdv: 'CP000008', Descricao: 'COCA COLA 2L', Status: 1, ListaPreco: [{ Preco: 15 }] }
        ]
      }
    ]
  }, REFRI_2L_ID).passos;

  return { s350, s600, s2L };
}

function buildCleberComboFixture({ productStatus = 1, active = true } = {}) {
  const apiSteps = {
    product: {
      IdProduto: COMBO_BURGUER_ID,
      Codigo: '1807',
      CodigoPdv: '001386',
      Descricao: 'Combo Plus Burguer',
      MostrarDelivery: true,
      Status: productStatus,
      ListaPreco: [{ Preco: 67 }],
      FkGrupo: {
        IdGrupo: COMBO_GROUP_ID,
        Descricao: 'Combo Plus',
        TipoGrupo: 1,
        MostrarDelivery: true,
        TemProduto: true,
        Status: 1
      }
    },
    passos: [
      {
        IdProdutoPassos: 'DDF4A9F6-F4D9-4A79-BA9E-4D2A42AD7841',
        NumeroPasso: 0,
        SubTitulo: 'Ponto da carne',
        Obrigatoriedade: true,
        QtdMin: 1,
        QtdMax: 1,
        QtdFree: 0,
        TipoCalcCustom: 0,
        Status: 1,
        FkGrupo: { IdGrupo: '77777777-7777-4777-8777-777777777770', TipoGrupo: 2, Status: 1 },
        ListaProdutos: [
          { IdProduto: '30E4D6B4-D4F3-4123-BD7F-3D2E174E3367', Codigo: '1067', CodigoPdv: 'C29', Descricao: 'Bem passada', Status: 1, ListaPreco: [{ Preco: 0 }] }
        ]
      },
      {
        IdProdutoPassos: '21B0700C-55FF-443E-8AE9-90B2FE4735B0',
        NumeroPasso: 1,
        SubTitulo: 'Escolha sua porção',
        Obrigatoriedade: true,
        QtdMin: 1,
        QtdMax: 1,
        QtdFree: 0,
        TipoCalcCustom: 0,
        Status: 1,
        FkGrupo: { IdGrupo: '77777777-7777-4777-8777-777777777771', TipoGrupo: 2, Status: 1 },
        ListaProdutos: [
          { IdProduto: '6EA5E772-B084-4084-8FC5-3EBA0EF2A806', Codigo: '1825', CodigoPdv: 'C', Descricao: 'Nuggets', Status: 1, ListaPreco: [{ Preco: 2 }] }
        ]
      },
      {
        IdProdutoPassos: 'C15C69E2-8C16-4BEA-B343-0DC89C2D75E9',
        NumeroPasso: 2,
        SubTitulo: 'Escolha sua bebida',
        Obrigatoriedade: true,
        QtdMin: 1,
        QtdMax: 1,
        QtdFree: 0,
        TipoCalcCustom: 0,
        Status: 1,
        FkGrupo: { IdGrupo: '77777777-7777-4777-8777-777777777772', TipoGrupo: 2, Status: 1 },
        ListaProdutos: [
          { IdProduto: 'D6E86EF0-7A4B-4933-B9C4-772E4698E242', Codigo: '1827', CodigoPdv: 'CP000057', Descricao: 'Coca Cola', Status: 1, ListaPreco: [{ Preco: 0 }] }
        ]
      },
      {
        IdProdutoPassos: '44C29CC5-B906-4B62-A320-C9F26723B824',
        NumeroPasso: 3,
        SubTitulo: 'Escolha seu molho',
        Obrigatoriedade: false,
        QtdMin: 0,
        QtdMax: 3,
        QtdFree: 0,
        TipoCalcCustom: 0,
        Status: 1,
        FkGrupo: { IdGrupo: '77777777-7777-4777-8777-777777777773', TipoGrupo: 2, Status: 1 },
        ListaProdutos: [
          { IdProduto: '1E711CBB-A9F7-46BE-AD70-D8A0A4C400B5', Codigo: '1837', CodigoPdv: 'C', Descricao: 'Ketchup', Status: 1, ListaPreco: [{ Preco: 0 }] },
          { IdProduto: '9E11BF0F-129A-41A5-8801-5A517A1B0095', Codigo: '1079', CodigoPdv: 'C', Descricao: 'Mostarda', Status: 1, ListaPreco: [{ Preco: 0 }] }
        ]
      }
    ]
  };

  const parsed = parseGastrofoodStepsResponse(apiSteps, COMBO_BURGUER_ID);
  const productRow = {
    id: COMBO_BURGUER_ID,
    grupo_id: COMBO_GROUP_ID,
    codigo: '1807',
    codigo_pdv: '001386',
    name: 'Combo Plus Burguer',
    price: 67,
    image: 'https://cdn.gastrofood.com.br/burguerplus/combo-plus-burguer.jpg',
    ativo: active,
    Status: productStatus,
    MostrarDelivery: true
  };
  const groupRow = {
    id: COMBO_GROUP_ID,
    descricao: 'Combo Plus',
    TipoGrupo: 1,
    MostrarDelivery: true,
    TemProduto: true,
    Status: 1,
    ativo: true
  };

  return { parsed, productRow, groupRow };
}

test('normalizeSearchText normaliza acentos, hifens, unidades compactas e espacos', () => {
  assert.equal(normalizeSearchText('  Coca-Cola Zero  2L '), 'coca cola zero 2 l');
  assert.equal(normalizeSearchText('Coca 600ml'), normalizeSearchText('Coca 600 ML'));
  assert.equal(normalizeSearchText('Purê de Batatas / Feijão'), 'pure de batatas feijao');
});

test('Spec #3 — parseGastrofoodStepsResponse preserva QtdFree, NumeroPasso=0, TipoCalcCustom, produto_opcao_id e filtra Status!=1 e FkGrupo.Status!=1', () => {
  const fixture = buildOmeleteApiFixture();
  // Inject inactive steps (Status: 3 and FkGrupo.Status: 0) to verify Spec #3 filtering
  fixture.passos.push(
    {
      IdProdutoPassos: '99999999-9999-4999-8999-999999999991',
      NumeroPasso: 3,
      SubTitulo: 'Passo Pausado Status 3',
      Status: 3,
      FkGrupo: { TipoGrupo: 2, Status: 1 },
      ListaProdutos: [{ IdProduto: '33333333-3333-4333-8333-333333333331', Codigo: '3001', Descricao: 'Opcao A', Status: 1, ListaPreco: [{ Preco: 5 }] }]
    },
    {
      IdProdutoPassos: '99999999-9999-4999-8999-999999999992',
      NumeroPasso: 4,
      SubTitulo: 'Passo com FkGrupo Inativo',
      Status: 1,
      FkGrupo: { TipoGrupo: 2, Status: 2 },
      ListaProdutos: [{ IdProduto: '33333333-3333-4333-8333-333333333332', Codigo: '3002', Descricao: 'Opcao B', Status: 1, ListaPreco: [{ Preco: 5 }] }]
    }
  );

  const parsed = parseGastrofoodStepsResponse(fixture, OMELETE_ID);
  assert.equal(parsed.productMeta.codigo, '610');
  assert.equal(parsed.productMeta.codigo_pdv, '000206');
  assert.equal(parsed.productMeta.ativo, true);
  assert.equal(parsed.passos.length, 2);

  const step1 = parsed.passos[0];
  assert.equal(step1.pergunta, 'Escolha até 3 acompanhamentos');
  assert.equal(step1.qtd_free, 3);
  assert.equal(step1.qtd_min, 0);
  assert.equal(step1.qtd_max, 8);
  assert.equal(step1.numero_passo, 1);
  assert.equal(step1.obrigatorio, false);
  // Blank option, Status:0 option, and Status:3 option must all be excluded
  assert.equal(step1.opcoes.length, 4);
  const pure = step1.opcoes.find(o => o.codigo === '1795');
  assert.ok(pure);
  assert.equal(pure.codigo_pdv, 'C0023');
  assert.equal(pure.preco, 6);
  assert.equal(pure.produto_opcao_id, '37A0CA51-CB1B-4E37-B8BC-1D0C602824D3');

  const step2 = parsed.passos[1];
  assert.equal(step2.obrigatorio, true);
  assert.equal(step2.qtd_min, 1);
  assert.equal(step2.opcoes[0].preco, 0.5);

  // Verify paused product Status: 3 is flagged in productMeta.ativo = false
  const pausedCombo = buildCleberComboFixture({ productStatus: 3, active: false });
  assert.equal(pausedCombo.parsed.productMeta.status, 3);
  assert.equal(pausedCombo.parsed.productMeta.ativo, false);
  assert.equal(pausedCombo.parsed.passos[0].numero_passo, 0);
});

test('Spec #3 — shouldKeepCatalogGroup, shouldKeepCatalogProduct e filterGastrofoodCatalog bloqueiam TipoGrupo=2, delivery=false e Status em [0,2,3]', () => {
  const { s600 } = buildDrinkStepsFixtures();

  // Groups
  assert.equal(shouldKeepCatalogGroup({ id: 'g1', descricao: 'Lanches' }), true); // Cached Supabase row
  assert.equal(shouldKeepCatalogGroup({ id: 'g2', descricao: 'Combos', TipoGrupo: 1, MostrarDelivery: true, TemProduto: true, Status: 1 }), true);
  assert.equal(shouldKeepCatalogGroup({ id: 'g3', descricao: 'Interno Passos', TipoGrupo: 2, Status: 1 }), false);
  assert.equal(shouldKeepCatalogGroup({ id: 'g4', description: 'Drinks Salão', delivery: false, active: true }), false);
  assert.equal(shouldKeepCatalogGroup({ id: 'g5', descricao: 'Sem Delivery', MostrarDelivery: false, Status: 1 }), false);
  assert.equal(shouldKeepCatalogGroup({ id: 'g6', descricao: 'Grupo Vazio', TemProduto: false, Status: 1 }), false);
  assert.equal(shouldKeepCatalogGroup({ id: 'g7', descricao: 'Grupo Pausado', TipoGrupo: 1, Status: 3 }), false);

  // Products
  assert.equal(shouldKeepCatalogProduct({ id: REFRI_600_ID, name: 'Refrigerante 600 ml', price: 0, ativo: true }, s600), true);
  assert.equal(shouldKeepCatalogProduct({ id: DUMMY_COCA_ID, name: 'COCA COLA LATA 350 MLlll', price: 0, ativo: true }, []), false);
  assert.equal(shouldKeepCatalogProduct({ id: 'x1', name: 'Sachê Ketchup', price: 0, ativo: true }, []), true);
  assert.equal(shouldKeepCatalogProduct({ id: COMBO_BURGUER_ID, name: 'Combo Plus Burguer', price: 67, Status: 3 }, []), false);
  assert.equal(shouldKeepCatalogProduct({ id: 'p-status2', name: 'Burger Sazonal', price: 42, Status: 2 }, []), false);
  assert.equal(shouldKeepCatalogProduct({ id: 'p-nodeliv', name: 'Chopp Salão', price: 18, delivery: false }, []), false);
  assert.equal(shouldKeepCatalogProduct({ id: 'p-nodeliv2', name: 'Prato Executivo Salão', price: 32, MostrarDelivery: false }, []), false);
  assert.equal(computeProductMinDisplayPrice({ id: REFRI_600_ID, price: 0 }, s600), 9);

  // Full catalog filter excludes products whose parent group has delivery: false or TipoGrupo: 2
  const filtered = filterGastrofoodCatalog({
    grupos: [
      { id: 'g-combos', description: 'Combo Plus', delivery: true, TipoGrupo: 1, Status: 1 },
      { id: 'g-drinks', description: 'Drinks', delivery: false, TipoGrupo: 1, Status: 1 },
      { id: 'g-step', description: 'Molhos Internos', delivery: true, TipoGrupo: 2, Status: 1 }
    ],
    produtos: [
      { id: 'p-ok', groupId: 'g-combos', name: 'Combo Plus Ultra', price: 69, active: true, delivery: true, Status: 1 },
      { id: 'p-paused', groupId: 'g-combos', name: 'Combo Plus Burguer', price: 67, active: true, delivery: true, Status: 3 },
      { id: 'p-drink', groupId: 'g-drinks', name: 'Caipirinha', price: 25, active: true, delivery: true, Status: 1 },
      { id: 'p-step', groupId: 'g-step', name: 'Nuggets Interno', price: 2, active: true, delivery: true, Status: 1 }
    ]
  });
  assert.deepEqual(filtered.grupos.map(g => g.id), ['g-combos']);
  assert.deepEqual(filtered.produtos.map(p => p.id), ['p-ok']);
});

test('searchCatalogAndSubitems encontra Coca Cola dentro de Refrigerante 350ml, 600ml e 2L e oculta grupos delivery:false / produtos Status:3', () => {
  const { s350, s600, s2L } = buildDrinkStepsFixtures();
  const omeleteParsed = parseGastrofoodStepsResponse(buildOmeleteApiFixture(), OMELETE_ID);

  const produtos = [
    { id: OMELETE_ID, codigo: '610', codigo_pdv: '000206', grupo_id: 'g-ref', name: 'OMELETE', price: 28, ativo: true },
    { id: REFRI_350_ID, codigo: '328', codigo_pdv: '57', grupo_id: 'g-beb', name: 'Refrigerante 350 ml', price: 7, ativo: true },
    { id: REFRI_600_ID, codigo: '1102', codigo_pdv: '91', grupo_id: 'g-beb', name: 'Refrigerante 600 ml', price: 0, ativo: true },
    { id: REFRI_2L_ID, codigo: '895', codigo_pdv: '8', grupo_id: 'g-beb', name: 'Refrigerante 2 L', price: 0, ativo: true },
    { id: DUMMY_COCA_ID, codigo: '1877', grupo_id: 'g-beb', name: 'COCA COLA LATA 350 MLlll', price: 0, ativo: true },
    { id: COMBO_BURGUER_ID, codigo: '1807', grupo_id: 'g-ref', name: 'Combo Plus Burguer', price: 67, Status: 3, ativo: true },
    { id: 'DRINK-SALAO', codigo: '999', grupo_id: 'g-salao', name: 'Coca-Cola Salão', price: 8, ativo: true }
  ];
  const grupos = [
    { id: 'g-ref', descricao: 'Refeições' },
    { id: 'g-beb', descricao: 'Bebidas' },
    { id: 'g-salao', descricao: 'Salão', delivery: false }
  ];
  const passosByProduto = new Map([
    [OMELETE_ID, omeleteParsed.passos],
    [REFRI_350_ID, s350],
    [REFRI_600_ID, s600],
    [REFRI_2L_ID, s2L]
  ]);

  const cocaRes = searchCatalogAndSubitems({ produtos, grupos, passosByProduto, termo: 'Coca-Cola' });
  const foundNames = cocaRes.resultados.map(r => r.nome);
  assert.ok(foundNames.includes('Refrigerante 350 ml'));
  assert.ok(foundNames.includes('Refrigerante 600 ml'));
  assert.ok(foundNames.includes('Refrigerante 2 L'));
  assert.equal(foundNames.includes('COCA COLA LATA 350 MLlll'), false);
  assert.equal(foundNames.includes('Coca-Cola Salão'), false);

  const comboRes = searchCatalogAndSubitems({ produtos, grupos, passosByProduto, termo: 'Combo Plus Burguer' });
  assert.equal(comboRes.resultados.some(r => r.id === COMBO_BURGUER_ID), false);

  const pureRes = searchCatalogAndSubitems({ produtos, grupos, passosByProduto, termo: 'purê de batatas' });
  const omeleteMatch = pureRes.resultados.find(r => r.nome === 'OMELETE');
  assert.ok(omeleteMatch);
  assert.ok(omeleteMatch.subitens_correspondentes.some(s => s.opcao_nome === 'Purê'));
});

test('computeStepOptionsPricingAndBuildCustomItems aplica QtdFree=3 na Omelete da Rose, detecta descartaveis obrigatorio e cobra 4o item', () => {
  const { passos } = parseGastrofoodStepsResponse(buildOmeleteApiFixture(), OMELETE_ID);
  const product = { id: OMELETE_ID, codigo: '610', codigo_pdv: '000206', name: 'OMELETE', price: 28 };

  const roseRes = computeStepOptionsPricingAndBuildCustomItems({
    product,
    steps: passos,
    requestedOptions: [
      { name: 'Arroz' },
      { name: 'Feijão' },
      { name: 'Purê de batatas' }
    ]
  });

  assert.equal(roseRes.base_price, 28);
  assert.equal(roseRes.extras_total, 0);
  assert.equal(roseRes.unit_total, 28);
  assert.equal(roseRes.itemsCuston.length, 3);
  assert.deepEqual(roseRes.itemsCuston.map(c => c.code), ['1085', '1087', '1795']);
  assert.deepEqual(roseRes.itemsCuston.map(c => c.codePdv), ['C021', 'C022', 'C0023']);
  assert.deepEqual(roseRes.itemsCuston.map(c => c.price), [0, 0, 0]);
  assert.equal(roseRes.itemsCuston[2].id, '37A0CA51-CB1B-4E37-B8BC-1D0C602824D3');
  assert.match(roseRes.itemsCuston[2].idBag, UUID_V4_LIKE_REGEX);
  assert.equal(roseRes.itemsCuston[0].fkPasso, PASSO_ACOMP_ID);
  assert.equal(roseRes.itemsCuston[0].numberPasso, 1);
  assert.equal(roseRes.missing_mandatory_steps.length, 1);
  assert.equal(roseRes.missing_mandatory_steps[0].pergunta, 'Deseja descartáveis?');

  const fourItemsRes = computeStepOptionsPricingAndBuildCustomItems({
    product,
    steps: passos,
    requestedOptions: [
      { name: 'Arroz Branco' },
      { name: 'Feijão' },
      { name: 'Purê' },
      { name: 'Batata Frita' },
      { name: 'Sim' }
    ]
  });
  assert.equal(fourItemsRes.missing_mandatory_steps.length, 0);
  assert.equal(fourItemsRes.extras_total, 6.5);
  assert.equal(fourItemsRes.unit_total, 34.5);
  assert.deepEqual(fourItemsRes.itemsCuston.map(c => c.price), [0, 0, 0, 6, 0.5]);
});

test('TipoCalcCustom = 1 (Média/Rateio) e TipoCalcCustom = 2 (Maior Preço) calculam items[i].price e subTotal exatos', () => {
  const PIZZA_MEDIA_ID = 'AAAAAAAA-1111-4111-8111-111111111111';
  const PIZZA_MAIOR_ID = 'BBBBBBBB-2222-4222-8222-222222222222';
  const PASSO_SABORES_ID = 'CCCCCCCC-3333-4333-8333-333333333333';

  const buildPizzaSteps = (tipoCalc) => parseGastrofoodStepsResponse({
    passos: [
      {
        IdProdutoPassos: PASSO_SABORES_ID,
        NumeroPasso: 1,
        SubTitulo: 'Escolha os sabores',
        Obrigatoriedade: true,
        QtdMin: 2,
        QtdMax: 3,
        QtdFree: 0,
        TipoCalcCustom: tipoCalc,
        Status: 1,
        ListaProdutos: [
          { IdProduto: 'DDDDDDDD-4444-4444-8444-444444444401', Codigo: '501', CodigoPdv: 'P01', Descricao: 'Mussarela', Status: 1, ListaPreco: [{ Preco: 40 }] },
          { IdProduto: 'DDDDDDDD-4444-4444-8444-444444444402', Codigo: '502', CodigoPdv: 'P02', Descricao: 'Calabresa', Status: 1, ListaPreco: [{ Preco: 50 }] },
          { IdProduto: 'DDDDDDDD-4444-4444-8444-444444444403', Codigo: '503', CodigoPdv: 'P03', Descricao: 'Frango Catupiry', Status: 1, ListaPreco: [{ Preco: 41 }] },
          { IdProduto: 'DDDDDDDD-4444-4444-8444-444444444404', Codigo: '504', CodigoPdv: 'P04', Descricao: 'Camarão', Status: 1, ListaPreco: [{ Preco: 62 }] }
        ]
      }
    ]
  }, tipoCalc === 1 ? PIZZA_MEDIA_ID : PIZZA_MAIOR_ID).passos;

  const stepsMedia = buildPizzaSteps(1);
  const stepsMaior = buildPizzaSteps(2);

  // Min display price for QtdMin=2 on TipoCalcCustom 1 or 2 must be R$ 40,00 (NOT 2 * 40 = 80!)
  assert.equal(computeProductMinDisplayPrice({ id: PIZZA_MEDIA_ID, price: 0 }, stepsMedia), 40);
  assert.equal(computeProductMinDisplayPrice({ id: PIZZA_MAIOR_ID, price: 0 }, stepsMaior), 40);

  const produtos = [
    { id: PIZZA_MEDIA_ID, codigo: '900', codigo_pdv: 'PZ1', name: 'Pizza Grande (Média)', price: 0, ativo: true },
    { id: PIZZA_MAIOR_ID, codigo: '901', codigo_pdv: 'PZ2', name: 'Pizza Grande (Maior Preço)', price: 0, ativo: true }
  ];
  const passosByProduto = new Map([
    [PIZZA_MEDIA_ID, stepsMedia],
    [PIZZA_MAIOR_ID, stepsMaior]
  ]);

  // 1) TipoCalcCustom = 1 (Média): 2 sabores (40 + 50) / 2 = 45.00
  const resMedia2 = buildOfficialGastrofoodFinalizePayload({
    jsOrder: {
      items: [
        {
          id: PIZZA_MEDIA_ID,
          amount: 1,
          price: 90, // Even if LLM wrongly summed 40+50=90, catalog + TipoCalcCustom=1 computes exact 45.00!
          itemsCuston: [{ name: 'Mussarela', amount: 1 }, { name: 'Calabresa', amount: 1 }]
        }
      ]
    }
  }, { defaultStoreId: BURGUER_PLUS_STORE_ID, catalog: { produtos, passosByProduto } });

  assert.equal(resMedia2.payload.jsOrder.items[0].price, 45);
  assert.equal(resMedia2.payload.jsOrder.subTotal, 45);
  assert.deepEqual(resMedia2.payload.jsOrder.items[0].itemsCuston.map(c => c.price), [20, 25]);
  assert.deepEqual(resMedia2.payload.jsOrder.items[0].itemsCuston.map(c => c.typeCalc), [1, 1]);

  // 2) TipoCalcCustom = 1 (Média) com 3 sabores e dízima periódica: (40 + 40 + 41) / 3 = 40.33
  const resMedia3 = buildOfficialGastrofoodFinalizePayload({
    jsOrder: {
      items: [
        {
          id: PIZZA_MEDIA_ID,
          amount: 2,
          itemsCuston: [{ name: 'Mussarela', amount: 2 }, { name: 'Frango Catupiry', amount: 1 }]
        }
      ]
    }
  }, { defaultStoreId: BURGUER_PLUS_STORE_ID, catalog: { produtos, passosByProduto } });

  const itemM3 = resMedia3.payload.jsOrder.items[0];
  const customSumM3 = Number(itemM3.itemsCuston.reduce((acc, c) => acc + c.amount * c.price, 0).toFixed(2));
  assert.equal(itemM3.price, 40.33);
  assert.equal(customSumM3, 40.33);
  assert.equal(resMedia3.payload.jsOrder.subTotal, Number((2 * 40.33).toFixed(2)));

  // 3) TipoCalcCustom = 2 (Maior Preço): Mussarela (40) + Camarão (62) => 62.00
  const resMaior = buildOfficialGastrofoodFinalizePayload({
    jsOrder: {
      items: [
        {
          id: PIZZA_MAIOR_ID,
          amount: 1,
          price: 102, // LLM wrongly summed 40+62; must resolve to 62.00!
          itemsCuston: [{ name: 'Mussarela', amount: 1 }, { name: 'Camarão', amount: 1 }]
        }
      ]
    }
  }, { defaultStoreId: BURGUER_PLUS_STORE_ID, catalog: { produtos, passosByProduto } });

  const itemMaior = resMaior.payload.jsOrder.items[0];
  assert.equal(itemMaior.price, 62);
  assert.equal(resMaior.payload.jsOrder.subTotal, 62);
  assert.equal(Number(itemMaior.itemsCuston.reduce((acc, c) => acc + c.amount * c.price, 0).toFixed(2)), 62);
  assert.deepEqual(itemMaior.itemsCuston.map(c => c.typeCalc), [2, 2]);
});

test('CLEBER #14351 ROOT CAUSE FIX — Combo Plus Burguer R$ 67 + Nuggets R$ 2 gera items[0].price = 69, subTotal = 69, origin = 13, custumer Ddi 55 e root estrito { jsOrder }', () => {
  const { parsed, productRow, groupRow } = buildCleberComboFixture({ productStatus: 1, active: true });
  const catalog = {
    grupos: [groupRow],
    produtos: [productRow],
    passosByProduto: new Map([[COMBO_BURGUER_ID, parsed.passos]])
  };

  for (const llmItemPrice of [67, 69]) {
    const dirtyInput = {
      AGuidEstab: BURGUER_PLUS_STORE_ID,
      AIdEstab: BURGUER_PLUS_STORE_ID,
      GuidEstab: BURGUER_PLUS_STORE_ID,
      AIdStore: BURGUER_PLUS_STORE_ID,
      jsOrder: {
        origin: 2, // Legacy template value that MUST be overridden to 13!
        module: 1,
        fkStore: `{${BURGUER_PLUS_STORE_ID}}`,
        fkCustomer: `{${CLEBER_CUSTOMER_ID}}`,
        txDelivery: 0,
        discount: 0,
        troco: 0,
        total: 74,
        pagto: 'Cartão de Débito',
        received: 67, // Under-quoted received must clamp to >= netOrderDue (69)!
        cpf: '',
        estimatedDeliveryInMinutes: '16 mins',
        customer: {
          IdUsuario: CLEBER_CUSTOMER_ID,
          NomeRazao: 'Cleber Sousa Fernandes',
          Ddi: '+55',
          Telefone: '5511993788988'
        },
        address: {
          Cep: '06754-160',
          Logradouro: 'Praça Miguel Ortega',
          Numero: '439',
          Bairro: 'Parque Assunção',
          Cidade: 'Taboão da Serra',
          Uf: 'sp',
          Distancia: '0,222 km',
          Tempo: '1 min',
          Latitude: '-23.604715',
          Longitude: '-46.7634516'
        },
        items: [
          {
            id: COMBO_BURGUER_ID,
            name: 'Combo Plus Burguer',
            amount: 1,
            price: llmItemPrice,
            itemsCuston: [
              { name: 'Bem passada', amount: 1 },
              { name: 'Nuggets', amount: 1, price: 2 },
              { name: 'Coca Cola', amount: 1 },
              { name: 'Ketchup', amount: 1 },
              { name: 'Mostarda', amount: 1 }
            ]
          }
        ]
      }
    };

    const result = buildOfficialGastrofoodFinalizePayload(dirtyInput, {
      defaultStoreId: BURGUER_PLUS_STORE_ID,
      catalog
    });

    assert.equal(result.missingMandatoryWarnings.length, 0);
    assert.equal(result.unavailableCatalogItems.length, 0);

    // 1. Root object MUST ONLY contain `jsOrder`
    assert.deepEqual(Object.keys(result.payload), ['jsOrder']);

    const { jsOrder } = result.payload;

    // 2. Forbidden keys inside `jsOrder` MUST NOT exist
    assert.equal('customer' in jsOrder, false);
    assert.equal('troco' in jsOrder, false);
    assert.equal('total' in jsOrder, false);
    assert.equal('total_original' in jsOrder, false);
    assert.equal('storeId' in jsOrder, false);
    assert.equal('AGuidEstab' in jsOrder, false);

    // 3. Official Spec #4 header fields
    assert.match(jsOrder.idBag, UUID_V4_LIKE_REGEX);
    assert.equal(jsOrder.fkStore, BURGUER_PLUS_STORE_ID);
    assert.equal(jsOrder.fkCustomer, CLEBER_CUSTOMER_ID);
    assert.equal(jsOrder.origin, GASTROFOOD_CHATBOT_CRM_ORIGIN);
    assert.equal(jsOrder.origin, 13);
    assert.equal(jsOrder.module, 1);
    assert.equal(jsOrder.pagto, 'Debito com Maquininha');
    assert.equal(jsOrder.estimatedDeliveryInMinutes, '16 mins');

    // 4. Exact price invariant: items[0].price = 69 (67 + 2), subTotal = 69, received = 69
    assert.equal(jsOrder.items.length, 1);
    const comboItem = jsOrder.items[0];
    assert.equal(comboItem.id, COMBO_BURGUER_ID);
    assert.match(comboItem.idBag, UUID_V4_LIKE_REGEX);
    assert.equal(comboItem.code, '1807');
    assert.equal(comboItem.codePdv, '001386');
    assert.equal(comboItem.amount, 1);
    assert.equal(comboItem.unitary, 'UN');
    assert.equal(comboItem.price, 69);
    assert.equal(comboItem.generatesPoints, false);
    assert.equal(comboItem.imgProd, 'https://cdn.gastrofood.com.br/burguerplus/combo-plus-burguer.jpg');

    assert.equal(comboItem.itemsCuston.length, 5);
    assert.equal(comboItem.itemsCuston[0].numberPasso, 0); // Bem passada NumeroPasso = 0 preserved!
    assert.equal(comboItem.itemsCuston[1].id, '6EA5E772-B084-4084-8FC5-3EBA0EF2A806');
    assert.equal(comboItem.itemsCuston[1].code, '1825');
    assert.equal(comboItem.itemsCuston[1].price, 2);
    assert.equal(comboItem.itemsCuston[1].fkPasso, '21B0700C-55FF-443E-8AE9-90B2FE4735B0');

    const mathSubTotal = Number(jsOrder.items.reduce((acc, it) => acc + (it.amount * it.price), 0).toFixed(2));
    assert.equal(jsOrder.subTotal, 69);
    assert.equal(jsOrder.subTotal, mathSubTotal);
    assert.equal(jsOrder.txDelivery, 0);
    assert.equal(jsOrder.discount, 0);
    assert.equal(jsOrder.received, 69);

    // 5. `custumer` (exact spelling with `u`) & `address`
    assert.deepEqual(jsOrder.custumer, {
      IdUsuario: CLEBER_CUSTOMER_ID,
      NomeRazao: 'Cleber Sousa Fernandes',
      Fantasia: '',
      CpfCnpj: '',
      Ddi: '55',
      Telefone: '11993788988'
    });
    assert.equal(jsOrder.address.IdEndereco, ZERO_UUID);
    assert.equal(jsOrder.address.Cep, '06754160');
    assert.equal(jsOrder.address.Distancia, '0,222');
    assert.equal(jsOrder.address.Uf, 'SP');

    // 6. Availability targets for ValidateGroupsByDisponibility & ValidateProductsByDisponibility
    assert.deepEqual(result.availabilityTargets.groupUuids, [COMBO_GROUP_ID]);
    assert.deepEqual(result.availabilityTargets.bracedGroupUuids, [`{${COMBO_GROUP_ID}}`]);
    assert.equal(result.availabilityTargets.productUuids.length, 6); // 1 parent + 5 selected options
    assert.ok(result.availabilityTargets.bracedProductUuids.includes(`{${COMBO_BURGUER_ID}}`));
    assert.ok(result.availabilityTargets.bracedProductUuids.includes('{6EA5E772-B084-4084-8FC5-3EBA0EF2A806}'));

    // 7. Zero TJSONNull (`:null`) anywhere in serialized JSON
    const serialized = JSON.stringify(result.payload);
    assert.equal(serialized.includes(':null'), false);
  }
});

test('Spec #3 Guard — Pedido de produto pausado (Status: 3) nao troca silenciosamente por outro lanche e expoe UUID em availabilityTargets + unavailableCatalogItems', () => {
  const { parsed, productRow, groupRow } = buildCleberComboFixture({ productStatus: 3, active: false });
  const ACTIVE_BIG_ID = '193B800A-E0DF-49FE-B50C-67FF67F73580';
  const catalog = {
    grupos: [groupRow],
    produtos: [
      productRow, // Status: 3 ("Combo Plus Burguer")
      {
        id: ACTIVE_BIG_ID,
        grupo_id: COMBO_GROUP_ID,
        codigo: '1864',
        codigo_pdv: '1871',
        name: 'Combo Plus Big Burguer',
        price: 68,
        Status: 1,
        ativo: true
      }
    ],
    passosByProduto: new Map([[COMBO_BURGUER_ID, parsed.passos]])
  };

  const res = buildOfficialGastrofoodFinalizePayload({
    jsOrder: {
      items: [{ name: 'Combo Plus Burguer', amount: 1 }]
    }
  }, { defaultStoreId: BURGUER_PLUS_STORE_ID, catalog });

  assert.equal(res.payload.jsOrder.items[0].id, COMBO_BURGUER_ID);
  assert.ok(res.availabilityTargets.productUuids.includes(COMBO_BURGUER_ID));
  assert.equal(res.unavailableCatalogItems.length, 1);
  assert.equal(res.unavailableCatalogItems[0].uuid, COMBO_BURGUER_ID);
});

test('resolveAndNormalizeGastrofoodOrder soma opcionais pagos em items[i].price (Omelete + Refrigerante 600ml R$ 9 => item.price = 9, subTotal = 37)', () => {
  const { passos: omeletePassos } = parseGastrofoodStepsResponse(buildOmeleteApiFixture(), OMELETE_ID);
  const { s600 } = buildDrinkStepsFixtures();

  const produtos = [
    { id: OMELETE_ID, codigo: '610', codigo_pdv: '000206', name: 'OMELETE', price: 28, ativo: true },
    { id: REFRI_600_ID, codigo: '1102', codigo_pdv: '91', name: 'Refrigerante 600 ml', price: 0, ativo: true }
  ];
  const passosByProduto = new Map([
    [OMELETE_ID, omeletePassos],
    [REFRI_600_ID, s600]
  ]);

  const rawOrder = {
    jsOrder: {
      name: 'Rose',
      txDelivery: 5,
      items: [
        {
          id: OMELETE_ID,
          name: 'Omelete',
          amount: 1,
          price: 28,
          complement: 'Sem tomate, com bastante queijo',
          itemsCuston: [
            { name: 'Arroz branco', price: 6, amount: 1 },
            { name: 'Feijão', price: 6, amount: 1 },
            { name: 'Purê de batatas', price: 6, amount: 1 },
            { name: 'Não', price: 0, amount: 1 }
          ]
        },
        {
          id: REFRI_600_ID,
          name: 'Refrigerante 600 ml',
          amount: 1,
          price: 9, // LLM sent 9 on zero-base item AND 9 in itemsCuston: must NOT double-count to 18!
          itemsCuston: [
            { name: 'Coca Cola 600 ml', price: 9, amount: 1 }
          ]
        }
      ]
    }
  };

  const resolved = resolveAndNormalizeGastrofoodOrder(rawOrder, { produtos, passosByProduto }, BURGUER_PLUS_STORE_ID);
  const omeleteItem = resolved.payload.jsOrder.items[0];
  const refriItem = resolved.payload.jsOrder.items[1];

  assert.equal(omeleteItem.code, '610');
  assert.equal(omeleteItem.codePdv, '000206');
  assert.equal(omeleteItem.price, 28);
  assert.deepEqual(omeleteItem.itemsCuston.map(c => c.code), ['1085', '1087', '1795', '1885']);
  assert.deepEqual(omeleteItem.itemsCuston.map(c => c.price), [0, 0, 0, 0]);

  // Spec #4: parent unit price MUST include paid step options (0 + 9 = 9, NOT 0 and NOT 18!)
  assert.equal(refriItem.code, '1102');
  assert.equal(refriItem.price, 9);
  assert.equal(refriItem.itemsCuston[0].code, '1744');
  assert.equal(refriItem.itemsCuston[0].price, 9);

  assert.equal(resolved.payload.jsOrder.subTotal, 37);
  assert.equal(resolved.payload.jsOrder.txDelivery, 5);
  assert.equal(resolved.payload.jsOrder.received, 42);
  assert.equal(resolved.missingMandatoryWarnings.length, 0);
});

test('formatStepsForAITool exibe regras claras para QtdFree, TipoCalcCustom=1 (Media) e TipoCalcCustom=2 (Maior Preco)', () => {
  const { passos } = parseGastrofoodStepsResponse(buildOmeleteApiFixture(), OMELETE_ID);
  const formatted = formatStepsForAITool({ id: OMELETE_ID, codigo: '610', name: 'OMELETE', price: 28 }, passos);
  assert.equal(formatted.passos.length, 2);
  assert.equal(formatted.passos[0].qtd_gratis, 3);
  assert.match(formatted.passos[0].regra_cobranca, /3.*gr[aá]tis/i);
  assert.equal(formatted.passos[1].obrigatorio, true);

  const formattedMaior = formatStepsForAITool(
    { id: 'pz', name: 'Pizza', price: 0 },
    [{ id: 'st1', numero_passo: 1, tipo_calc_custom: 2, obrigatorio: true, qtd_min: 2, qtd_max: 2, ativo: true, opcoes: [{ id: 'o1', descricao: 'Calabresa', preco: 50, ativo: true }] }]
  );
  assert.match(formattedMaior.passos[0].regra_cobranca, /MAIOR PRE[CÇ]O/i);
});

test('searchCatalogAndSubitems e resolveAndNormalizeGastrofoodOrder priorizam bebidas dedicadas sobre combos multi-passos para Coca-Cola', () => {
  const { s350, s600, s2L } = buildDrinkStepsFixtures();
  const comboId = '193B800A-E0DF-49FE-B50C-67FF67F73580';
  const comboPassos = [
    {
      id: `p0_${comboId}`, raw_passo_id: 'p0', produto_id: comboId, pergunta: 'Ponto da carne',
      qtd_min: 1, qtd_max: 1, qtd_free: 0, obrigatorio: true, numero_passo: 0, ativo: true,
      opcoes: [{ id: `o0_${comboId}`, raw_opcao_id: 'o0', codigo: '1065', codigo_pdv: 'C', descricao: 'Ao ponto', preco: 0, ativo: true }]
    },
    {
      id: `p1_${comboId}`, raw_passo_id: 'p1', produto_id: comboId, pergunta: 'Porcao',
      qtd_min: 1, qtd_max: 1, qtd_free: 0, obrigatorio: true, numero_passo: 1, ativo: true,
      opcoes: [{ id: `o1_${comboId}`, raw_opcao_id: 'o1', codigo: '1676', codigo_pdv: 'C', descricao: 'Batata Frita', preco: 0, ativo: true }]
    },
    {
      id: `p2_${comboId}`, raw_passo_id: 'p2', produto_id: comboId, pergunta: 'Escolha seu refri',
      qtd_min: 1, qtd_max: 1, qtd_free: 0, obrigatorio: true, numero_passo: 2, ativo: true,
      opcoes: [{ id: `o2_${comboId}`, raw_opcao_id: 'o2', codigo: '1827', codigo_pdv: 'CP', descricao: 'Coca Cola', preco: 0, ativo: true }]
    },
    {
      id: `p3_${comboId}`, raw_passo_id: 'p3', produto_id: comboId, pergunta: 'Molho',
      qtd_min: 1, qtd_max: 1, qtd_free: 0, obrigatorio: true, numero_passo: 3, ativo: true,
      opcoes: [{ id: `o3_${comboId}`, raw_opcao_id: 'o3', codigo: '1837', codigo_pdv: 'C', descricao: 'Ketchup', preco: 0, ativo: true }]
    }
  ];

  const produtos = [
    { id: comboId, codigo: '1864', codigo_pdv: '1871', grupo_id: 'g-combo', name: 'Combo Plus Big Burguer', price: 68, ativo: true },
    { id: REFRI_350_ID, codigo: '328', codigo_pdv: '57', grupo_id: 'g-beb', name: 'Refrigerante 350 ml', price: 7, ativo: true },
    { id: REFRI_600_ID, codigo: '1102', codigo_pdv: '91', grupo_id: 'g-beb', name: 'Refrigerante 600 ml', price: 0, ativo: true },
    { id: REFRI_2L_ID, codigo: '895', codigo_pdv: '8', grupo_id: 'g-beb', name: 'Refrigerante 2 L', price: 0, ativo: true }
  ];
  const grupos = [
    { id: 'g-combo', descricao: 'Combo Plus' },
    { id: 'g-beb', descricao: 'Bebidas' }
  ];
  const passosByProduto = new Map([
    [comboId, comboPassos],
    [REFRI_350_ID, s350],
    [REFRI_600_ID, s600],
    [REFRI_2L_ID, s2L]
  ]);

  const res = searchCatalogAndSubitems({ produtos, grupos, passosByProduto, termo: 'Coca-Cola', limit: 3 });
  assert.deepEqual(
    res.resultados.map(r => r.nome).sort(),
    ['Refrigerante 2 L', 'Refrigerante 350 ml', 'Refrigerante 600 ml']
  );
  assert.equal(res.encontrados_como_sabores_ou_adicionais[0].produto_pai_nome, 'Refrigerante 350 ml');

  const resolved = resolveAndNormalizeGastrofoodOrder({
    jsOrder: {
      items: [{ name: 'Coca Cola 350ml', amount: 1 }]
    }
  }, { produtos, passosByProduto }, BURGUER_PLUS_STORE_ID);
  assert.equal(resolved.payload.jsOrder.items[0].name, 'Refrigerante 350 ml');
  assert.equal(resolved.payload.jsOrder.items[0].itemsCuston[0].name, 'Coca Cola');
  assert.equal(resolved.payload.jsOrder.items[0].price, 7);
  assert.equal(resolved.payload.jsOrder.subTotal, 7);
});

test('Spec #4 — Monte seu Lanche (2x R$ 29 = R$ 58), Pix Online vs Pix, Retirada (module=2 sem address), Dinheiro com troco e sanitizacao idempotente', () => {
  assert.equal(toSafeGastrofoodNumber('R$ 63,00', 0), 63);
  assert.equal(toSafeGastrofoodNumber('5,50', 0), 5.5);
  assert.equal(toSafeGastrofoodNumber('invalido', 12), 12);
  assert.equal(toSafeGastrofoodNumber(null, 0), 0);

  assert.equal(normalizeGastrofoodPaymentMethod('Pix Online'), 'Pix Online');
  assert.equal(normalizeGastrofoodPaymentMethod('Pix', { isPixOnline: true }), 'Pix Online');
  assert.equal(normalizeGastrofoodPaymentMethod('PIX na entrega'), 'Pix');
  assert.equal(normalizeGastrofoodPaymentMethod('Cartão de Débito'), 'Debito com Maquininha');
  assert.equal(normalizeGastrofoodPaymentMethod('Crédito'), 'Cartao Credito');
  assert.equal(normalizeGastrofoodPaymentMethod('Dinheiro'), 'Dinheiro');

  assert.equal(extractValidGastrofoodUuid(`{${BURGUER_PLUS_STORE_ID}}`), BURGUER_PLUS_STORE_ID);
  assert.equal(formatBracedGastrofoodUuid(BURGUER_PLUS_STORE_ID), `{${BURGUER_PLUS_STORE_ID}}`);

  const MONTE_ID = '4D551A14-8743-45CB-AD8D-3098F7DA800F';
  const P_PAO = '467358AC-83A7-410F-9B90-C22251DE695D';
  const P_PONTO = 'A896F0AC-5756-4DD6-A185-BFDD21E1A58F';
  const P_CARNE = 'BCB7D2A7-ABEC-4FEA-BD0F-933889607172';
  const P_ING = '5A4FBFA5-6DD0-4E69-B1D6-1E6E4DC95E0F';

  const produtos = [
    { id: MONTE_ID, codigo: '290', codigo_pdv: '300', name: 'Monte seu Lanche', price: 0, ativo: true }
  ];
  const passosByProduto = new Map([[MONTE_ID, [
    {
      id: `${P_PAO}_${MONTE_ID}`, raw_passo_id: P_PAO, produto_id: MONTE_ID,
      pergunta: 'Escolha seu Pao', qtd_min: 1, qtd_max: 1, qtd_free: 0, obrigatorio: true, numero_passo: 1, ativo: true,
      opcoes: [{ id: `o1_${MONTE_ID}`, codigo: '1113', codigo_pdv: '', descricao: 'Pao Brioche', preco: 3, ativo: true }]
    },
    {
      id: `${P_PONTO}_${MONTE_ID}`, raw_passo_id: P_PONTO, produto_id: MONTE_ID,
      pergunta: 'Escolha seu ponto da carne', qtd_min: 1, qtd_max: 1, qtd_free: 0, obrigatorio: true, numero_passo: 2, ativo: true,
      opcoes: [{ id: `o2_${MONTE_ID}`, codigo: '1065', codigo_pdv: 'C31', descricao: 'Ao ponto', preco: 0, ativo: true }]
    },
    {
      id: `${P_CARNE}_${MONTE_ID}`, raw_passo_id: P_CARNE, produto_id: MONTE_ID,
      pergunta: 'Escolha a Carne', qtd_min: 1, qtd_max: 1, qtd_free: 0, obrigatorio: true, numero_passo: 3, ativo: true,
      opcoes: [{ id: `o3_${MONTE_ID}`, codigo: '1757', codigo_pdv: 'C', descricao: 'Carne 150g', preco: 15, ativo: true }]
    },
    {
      id: `${P_ING}_${MONTE_ID}`, raw_passo_id: P_ING, produto_id: MONTE_ID,
      pergunta: 'Escolha os ingredientes', qtd_min: 2, qtd_max: 8, qtd_free: 0, obrigatorio: false, numero_passo: 4, ativo: true,
      opcoes: [
        { id: `o4_${MONTE_ID}`, codigo: '1053', codigo_pdv: 'C63', descricao: 'Mussarela', preco: 6, ativo: true },
        { id: `o5_${MONTE_ID}`, codigo: '1058', codigo_pdv: 'C', descricao: 'Alface e Tomate', preco: 5, ativo: true }
      ]
    }
  ]]]);

  const dirtyPayload = {
    jsOrder: {
      module: 1,
      txDelivery: 'R$ 5,00',
      received: 'R$ 100,00',
      discount: null,
      troco: null,
      pagto: 'Dinheiro',
      address: {
        Logradouro: 'Praça Miguel Ortega',
        Numero: '439',
        Distancia: '0 km', // Fake 0 km must be stripped to ""
        Latitude: '-23.604002', // Hardcoded fake lat must be stripped to ""
        Longitude: '-46.763923'
      },
      items: [
        {
          name: 'Monte seu Lanche',
          amount: 2,
          price: '0,00',
          passos_escolhidos: [
            { name: 'Pao Brioche', amount: 1 },
            { name: 'Ao ponto', amount: 1 },
            { name: 'Carne 150g', amount: 1 },
            { name: 'Queijo Muçarela', amount: 1 },
            { name: 'Alface e Tomate', amount: 1 }
          ]
        }
      ]
    }
  };

  // Supports positional `(payload, defaultStoreId, catalog)` signature too
  const { payload, missingMandatoryWarnings } = buildOfficialGastrofoodFinalizePayload(
    dirtyPayload,
    BURGUER_PLUS_STORE_ID,
    { produtos, passosByProduto }
  );

  assert.equal(missingMandatoryWarnings.length, 0);
  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes(':null'), false);
  assert.equal(payload.jsOrder.origin, 13);
  assert.equal(payload.jsOrder.items[0].price, 29); // 3 + 0 + 15 + 6 + 5 = 29 per unit!
  assert.equal(payload.jsOrder.items[0].amount, 2);
  assert.equal('id' in payload.jsOrder.items[0].itemsCuston[0], false); // non-UUID "o1" omitted from `id`
  assert.equal(payload.jsOrder.subTotal, 58); // 2 * 29 = 58
  assert.equal(payload.jsOrder.txDelivery, 5);
  assert.equal(payload.jsOrder.received, 100); // Dinheiro preserves received=100 (>= 63)
  assert.equal(payload.jsOrder.address.Distancia, '');
  assert.equal(payload.jsOrder.address.Latitude, '');
  assert.equal(payload.jsOrder.address.Longitude, '');

  // Idempotency check: running sanitizeOfficialGastrofoodFinalizePayload AFTER firewall mutates quote/customer
  // MUST NOT double-count addons (`29` stays `29`, `subTotal` stays `58`) and strips any accidental `customer`/`total`/`troco`!
  const pollutedByDownstream = {
    AGuidEstab: BURGUER_PLUS_STORE_ID,
    jsOrder: {
      ...payload.jsOrder,
      customer: { IdUsuario: CLEBER_CUSTOMER_ID, NomeRazao: 'Cleber', Ddi: '+55', Telefone: '11993788988' },
      custumer: { IdUsuario: CLEBER_CUSTOMER_ID, NomeRazao: 'Cleber', Ddi: '+55', Telefone: '11993788988' },
      total: 63,
      troco: 37
    }
  };
  const sanitized = sanitizeOfficialGastrofoodFinalizePayload(pollutedByDownstream);
  assert.deepEqual(Object.keys(sanitized), ['jsOrder']);
  assert.equal('customer' in sanitized.jsOrder, false);
  assert.equal('total' in sanitized.jsOrder, false);
  assert.equal('troco' in sanitized.jsOrder, false);
  assert.equal(sanitized.jsOrder.custumer.Ddi, '55');
  assert.equal(sanitized.jsOrder.items[0].price, 29);
  assert.equal(sanitized.jsOrder.subTotal, 58);
  assert.equal(sanitized.jsOrder.received, 100);

  // Module 2 (Retirada) + Pix Online: omits `address`, sets `txDelivery: 0`, sets `pagto: "Pix Online"`
  const pickupRes = buildOfficialGastrofoodFinalizePayload({
    jsOrder: {
      ...payload.jsOrder,
      module: 2,
      txDelivery: 5,
      pagto: 'Pix'
    }
  }, { defaultStoreId: BURGUER_PLUS_STORE_ID, catalog: { produtos, passosByProduto }, isPixOnline: true });

  assert.equal(pickupRes.payload.jsOrder.module, 2);
  assert.equal(pickupRes.payload.jsOrder.txDelivery, 0);
  assert.equal(pickupRes.payload.jsOrder.pagto, 'Pix Online');
  assert.equal(pickupRes.payload.jsOrder.received, 58);
  assert.equal('address' in pickupRes.payload.jsOrder, false);
});
