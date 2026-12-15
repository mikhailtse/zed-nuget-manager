import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addReference,
  removeReference,
  removeReferenceAttr,
  setCentralVersion,
  setReferenceVersion,
  readProjectFile,
} from '../src/msbuild.js';

const csproj = `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
  </PropertyGroup>

  <ItemGroup>
    <PackageReference Include="Alpha" Version="1.0.0" />
    <PackageReference Include="Gamma" Version="2.0.0">
      <PrivateAssets>all</PrivateAssets>
    </PackageReference>
    <!-- <PackageReference Include="Commented" Version="9.9.9" /> -->
  </ItemGroup>
</Project>
`;

test('updates a self-closing reference version', () => {
  const out = setReferenceVersion(csproj, 'alpha', '1.2.3');
  assert.match(out, /<PackageReference Include="Alpha" Version="1.2.3" \/>/);
  assert.equal(out.replace('1.2.3', '1.0.0'), csproj);
});

test('updates a reference that has child elements', () => {
  const out = setReferenceVersion(csproj, 'Gamma', '3.0.0');
  assert.match(out, /<PackageReference Include="Gamma" Version="3.0.0">\n      <PrivateAssets>all<\/PrivateAssets>\n    <\/PackageReference>/);
});

test('updates a <Version> child element', () => {
  const text = csproj.replace('<PackageReference Include="Alpha" Version="1.0.0" />', '<PackageReference Include="Alpha">\n      <Version>1.0.0</Version>\n    </PackageReference>');
  const out = setReferenceVersion(text, 'Alpha', '4.0.0');
  assert.match(out, /<Version>4.0.0<\/Version>/);
  assert.doesNotMatch(out, /Include="Alpha" Version=/);
});

test('refuses versions set through properties', () => {
  const text = csproj.replace('Version="1.0.0"', 'Version="$(AlphaVersion)"');
  assert.throws(() => setReferenceVersion(text, 'Alpha', '2.0.0'), /MSBuild property/);
});

test('adds a reference in sorted position with matching indentation', () => {
  const out = addReference(csproj, 'Beta', { Version: '5.0.0' });
  const lines = out.split('\n');
  const i = lines.findIndex((l) => l.includes('Include="Beta"'));
  assert.equal(lines[i], '    <PackageReference Include="Beta" Version="5.0.0" />');
  assert.ok(lines[i - 1].includes('Alpha'));
  assert.ok(lines[i + 1].includes('Gamma'));
});

test('adds an ItemGroup when the project has no references', () => {
  const text = '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <TargetFramework>net8.0</TargetFramework>\n  </PropertyGroup>\n</Project>\n';
  const out = addReference(text, 'Delta', { Version: '1.0.0' });
  assert.match(out, /\n  <ItemGroup>\n    <PackageReference Include="Delta" Version="1.0.0" \/>\n  <\/ItemGroup>\n<\/Project>/);
});

test('removes a reference and its whole lines, ignoring comments', () => {
  const out = removeReference(csproj, 'Gamma').text;
  assert.doesNotMatch(out, /Gamma|PrivateAssets/);
  assert.match(out, /Commented/);
  assert.equal(removeReference(csproj, 'Commented').removed, 0);
});

test('removes an ItemGroup left empty', () => {
  const text = '<Project>\n  <ItemGroup>\n    <PackageReference Include="Only" Version="1.0.0" />\n  </ItemGroup>\n</Project>\n';
  assert.equal(removeReference(text, 'Only').text, '<Project>\n</Project>\n');
});

test('VersionOverride set and removed', () => {
  const cpm = '<Project>\n  <ItemGroup>\n    <PackageReference Include="Alpha" />\n  </ItemGroup>\n</Project>\n';
  const withOverride = setReferenceVersion(cpm, 'Alpha', '2.0.0', 'VersionOverride');
  assert.match(withOverride, /<PackageReference Include="Alpha" VersionOverride="2.0.0" \/>/);
  assert.equal(removeReferenceAttr(withOverride, 'Alpha', 'VersionOverride'), cpm);
});

test('central versions are updated or inserted alphabetically', () => {
  const props = '<Project>\n  <ItemGroup>\n    <PackageVersion Include="Alpha" Version="1.0.0" />\n    <PackageVersion Include="Gamma" Version="1.0.0" />\n  </ItemGroup>\n</Project>\n';
  assert.match(setCentralVersion(props, 'gamma', '2.0.0'), /Include="Gamma" Version="2.0.0"/);
  const inserted = setCentralVersion(props, 'Beta', '3.0.0');
  assert.match(inserted, /Alpha.*\n    <PackageVersion Include="Beta" Version="3.0.0" \/>\n.*Gamma/);
});

test('keeps CRLF line endings', () => {
  const crlf = csproj.replace(/\n/g, '\r\n');
  const out = addReference(crlf, 'Beta', { Version: '1.0.0' });
  assert.doesNotMatch(out.replace(/\r\n/g, ''), /\n/);
});
