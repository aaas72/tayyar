/** help texts (ADR-084): the interface of the guide page; the guide itself lives in `@/i18n/help`. */
export const help = {
  pageTitle: "Yardım",
  description: "Tayyar'ı kullanmak için ihtiyacınız olan her şey. Komutlardaki adresler bu sunucunun adresidir.",
  topics: "Konular",
  search: "Yardımda ara",
  quickStart: "Hızlı başlangıç",
  quickStartIntro: "Yeniyseniz bu dört adımı sırayla izleyin.",
  noMatch: "Eşleşen konu yok.",
  results: "Arama sonuçları",
  resultsHeading: (count: number, query: string) => `“${query}” için ${count} konu`,
  tryAnother: "Başka bir kelime deneyin ya da soldaki konulara göz atın.",
  previousNext: "Önceki ve sonraki konu",
  previous: "Önceki",
  next: "Sonraki",
};
