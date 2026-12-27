import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { topics, unzipEntry } from './mlqa.ts';

function zipOf(name: string, content: string): Buffer {
  const data = deflateRawSync(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([local, Buffer.from(name), data, central, Buffer.from(name), end]);
}

test('a deflated zip entry is read back', () => {
  assert.equal(unzipEntry(zipOf('a.json', 'hello hello'), 'a.json').toString(), 'hello hello');
  assert.throws(() => unzipEntry(zipOf('a.json', 'x'), 'b.json'), /No b\.json/);
});

test('articles that share a question id are one topic', () => {
  const article = (...ids: string[]) =>
    ({ title: '', paragraphs: [{ context: '', qas: ids.map((id) => ({ id, question: '' })) }] });
  const [first, second] = topics([[article('1'), article('2'), article('3')], [article('1', '2'), article('4')]]);
  assert.equal(first![0], second![0]);
  assert.equal(first![1], second![0]);
  assert.notEqual(first![2], second![0]);
  assert.notEqual(second![1], second![0]);
});
