'use strict';

const { createChatServer } = require('./server');

const port = Number(process.env.PORT) || 3000;
const { httpServer } = createChatServer();

httpServer.listen(port, () => {
  console.log(`Chatroom running at http://localhost:${port}`);
});
