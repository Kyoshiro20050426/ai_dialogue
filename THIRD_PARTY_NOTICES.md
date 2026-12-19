# Third-party notices（同梱している第三者のコード）

このリポジトリには、次の第三者のコードが含まれています。それぞれのライセンスに従い、著作権表示と許諾表示をここに載せます。

| もの | 場所 | ライセンス |
|---|---|---|
| three.js 0.170.0 | `static/vendor/three.module.min.js` | MIT |
| webgl-noise（3Dシンプレックスノイズの関数） | `static/textfx.js` のシェーダーの中 | MIT |
| mulberry32（疑似乱数の関数） | `static/avatar/pointbody.js` | パブリックドメイン（表示義務なし。出典として記す） |
| three.js 0.170.0 の FBXLoader と、それが使う NURBSCurve・NURBSUtils（`examples/jsm/` から、手を入れずに同梱） | `static/vendor/addons/loaders/`・`static/vendor/addons/curves/` | MIT（three.js と同じ表示） |
| fflate 0.8.2（three.js 0.170.0 の `examples/jsm/libs/` に入っている版。FBXLoader が使う） | `static/vendor/addons/libs/fflate.module.js` | MIT |
| three-vrm の見本 `loadMixamoAnimation.js`・`mixamoVRMRigMap.js`（Mixamo の動きを VRM の骨に付け替える処理） | `static/avatar/mixamo.js`（手を入れて使用。変えたところはファイルの頭に記す） | MIT |
| Gaussian-VRM の `gvrm-format/vrm.js` の `loadMixamoAnimation`（上と同じ処理。参考にした） | `static/avatar/mixamo.js` | MIT |

### 同梱していないもの

| もの | 理由と入手のしかた |
|---|---|
| MediaPipe Tasks Vision 1.5.0（`@mediapipe/tasks-vision`）と、顔・手のモデル（`face_landmarker.task`・`hand_landmarker.task`） | Apache License 2.0（Copyright Google LLC）。約 25MB あるので、リポジトリには入れていない（`.gitignore` で `static/vendor/mediapipe/` を除いている）。コンソールでカメラをオンにしたときに、`app/vision_assets.py` が npm と Google のモデル置き場から決まった版をダウンロードし、SHA-256 で中身を確かめて置く。ライセンスの全文は、パッケージの `LICENSE` を `static/vendor/mediapipe/LICENSE` に一緒に置く。 |
| Mixamo の動き（FBX ファイル） | Adobe の Mixamo の条件で、ダウンロードした元のファイルを配布することはできないため、リポジトリに入れていない（`.gitignore` で `motions/` の FBX を除いている）。各自の Adobe ID で Mixamo からダウンロードして `motions/` に置く（README の「Mixamo の動き」）。条件は Adobe のサイトで最新のものを確かめること。 |

---

## three.js

https://github.com/mrdoob/three.js

```
The MIT License

Copyright © 2010-2024 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## webgl-noise

https://github.com/ashima/webgl-noise ・ https://github.com/stegu/webgl-noise

```
Copyright (C) 2011 by Ashima Arts (Simplex noise)
Copyright (C) 2011-2016 by Stefan Gustavson (Classic noise and others)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## mulberry32

Tommy Ettinger による疑似乱数生成器（パブリックドメイン）。

## three.js の FBXLoader・NURBSCurve・NURBSUtils

three.js 0.170.0 の `examples/jsm/` にあるファイル（https://github.com/mrdoob/three.js）。著作権表示と許諾表示は、上の「three.js」と同じ（Copyright © 2010-2024 three.js authors / MIT License）。

## fflate

https://github.com/101arrowz/fflate （three.js 0.170.0 に同梱されている 0.8.2）

```
MIT License

Copyright (c) 2023 Arjun Barrett

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## three-vrm

https://github.com/pixiv/three-vrm （`packages/three-vrm/examples/humanoidAnimation/loadMixamoAnimation.js`・`mixamoVRMRigMap.js`）

```
Copyright (c) 2019-2026 pixiv Inc.

MIT License

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Gaussian-VRM

https://github.com/naruya/gaussian-vrm （`gvrm-format/vrm.js`）

```
MIT License

Copyright (c) 2025 naruya

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
