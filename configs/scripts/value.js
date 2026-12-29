// Today's price only, written as in Wealth Atlas. Earlier days are uploaded by hand
exports.getValue = async () => {
  const answer = await fetch('https://example.com/price.json');
  if (!answer.ok) throw new Error(`The source answered ${answer.status}`);
  return (await answer.json()).price;
};
