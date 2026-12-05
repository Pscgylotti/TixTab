const query = new URLSearchParams(location.search);
if (query.get('lang') === 'zh-CN') {
  document.documentElement.lang = 'zh-CN';
  document.querySelector('#cancel span').textContent = '取消拖动';
  document.querySelector('#insert span').textContent = '拖到此处插入当前页';
}
for (const button of document.querySelectorAll('button')) {
  button.addEventListener('dragover', (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    button.dataset.over = 'true';
  });
  button.addEventListener('dragleave', () => delete button.dataset.over);
  button.addEventListener('drop', (event) => {
    event.preventDefault();
    delete button.dataset.over;
    window.captureDrag.drop(query.get('token'), button.id);
  });
}
document.addEventListener('dragover', (event) => event.preventDefault());
document.addEventListener('drop', (event) => event.preventDefault());
