// built-in sample word lists, kept in the same format the importer reads.
// tools/gen-wordlists.js writes one .txt per lesson into wordlists/ from this file.
const LESSONS = [{
  id: 'xby-1',
  name: '新标日初级上 第1课',
  note: '李さんは中国人です',
  text: `1	中国（ちゅうごく）①［名］
2	林（りん）①［专］
3	森（もり）①［专］
4	日本（にほん）②［专］
5	東京（とうきょう）⓪［专］
6	アメリカ⓪［专］
7	アメリカ人（アメリカじん）④［名］
8	学生（がくせい）⓪［名］
9	会社員（かいしゃいん）③［名］
10	留学生（りゅうがくせい）④［名］
11	教授（きょうじゅ）⓪［名］
12	社員（しゃいん）①［名］
13	店員（てんいん）⓪［名］
14	研究生（けんしゅうせい）③［名］
15	企業（きぎょう）①［名］
16	出迎え（でむかえ）⓪［名］
17	あの人（あのひと）②［代］
18	わたし⓪［代］
19	あなた②［代］
20	どうも⓪［副］
21	はい①［感］
22	いいえ③［感］
23	あっ①［感］`,
}];
if (typeof module !== 'undefined') module.exports = LESSONS;
else window.LESSONS = LESSONS;
