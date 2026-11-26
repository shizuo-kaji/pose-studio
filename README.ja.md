# Pose Studio

メッシュを変形し、保存したポーズをブラウザー上で混ぜられます。ペンギン・らせん・若葉のデモや、手元の OBJ で試せます。

**[GitHub Pages で Pose Studio を開く](https://shizuo-kaji.github.io/pose-studio/)** · [English](README.md)

[![左はハンドルで翼を動かしたペンギン。右は三角形のコントローラーでペンギン・らせん・若葉を混ぜて得た点群。](docs/pose-studio.png)](https://shizuo-kaji.github.io/pose-studio/)

## 試してみる

- **ポーズを作る。** ペンギンの翼を動かしてポーズを保存します。変形にはサーフェス ARAP、DQ スキニング、プローブ、ケージ、衝突、Poisson MLS、ShapeFlow を使えます。
- **保存したポーズを混ぜる。** タイムラインで線形・形状保持・形状マッチングの補間を比べられます。ポーズミキサーでは、多角形の中の点を動かして複数のポーズを同時に混ぜます。
- **異なる形状を混ぜる。** **補間 → 最適輸送** を選び、三角形の中の点を動かします。頂点ではそれぞれの形状が現れ、中央では 3 形状が均等に混ざります。OBJ や XYZ の点群も混ぜられ、結果は OBJ に書き出せます。

## ローカルで起動

Node.js 22.12 以上を使用します。

```sh
npm ci
npm run dev
```

テストは `npm test`、静的サイトのビルドは `npm run build` で実行できます。

## 元の Maya プロジェクト

Pose Studio は、鍛冶静雄が Autodesk Maya 向けに開発した形状処理ツールをもとにしています。 [ShapeFlowMaya](https://github.com/shizuo-kaji/ShapeFlowMaya) · [ProbeDeformerMaya](https://github.com/shizuo-kaji/ProbeDeformerMaya) · [CageDeformerMaya](https://github.com/shizuo-kaji/CageDeformerMaya) · [NWayBlenderMaya](https://github.com/shizuo-kaji/NWayBlenderMaya) · [PoissonMLS](https://github.com/shizuo-kaji/PoissonMLS)
