// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'basis.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

const BasisKindEnum _$basisKindEnum_election =
    const BasisKindEnum._('election');
const BasisKindEnum _$basisKindEnum_decision =
    const BasisKindEnum._('decision');
const BasisKindEnum _$basisKindEnum_paper = const BasisKindEnum._('paper');
const BasisKindEnum _$basisKindEnum_unknownDefaultOpenApi =
    const BasisKindEnum._('unknownDefaultOpenApi');

BasisKindEnum _$basisKindEnumValueOf(String name) {
  switch (name) {
    case 'election':
      return _$basisKindEnum_election;
    case 'decision':
      return _$basisKindEnum_decision;
    case 'paper':
      return _$basisKindEnum_paper;
    case 'unknownDefaultOpenApi':
      return _$basisKindEnum_unknownDefaultOpenApi;
    default:
      return _$basisKindEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<BasisKindEnum> _$basisKindEnumValues =
    BuiltSet<BasisKindEnum>(const <BasisKindEnum>[
  _$basisKindEnum_election,
  _$basisKindEnum_decision,
  _$basisKindEnum_paper,
  _$basisKindEnum_unknownDefaultOpenApi,
]);

Serializer<BasisKindEnum> _$basisKindEnumSerializer =
    _$BasisKindEnumSerializer();

class _$BasisKindEnumSerializer implements PrimitiveSerializer<BasisKindEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'election': 'election',
    'decision': 'decision',
    'paper': 'paper',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'election': 'election',
    'decision': 'decision',
    'paper': 'paper',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[BasisKindEnum];
  @override
  final String wireName = 'BasisKindEnum';

  @override
  Object serialize(Serializers serializers, BasisKindEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  BasisKindEnum deserialize(Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      BasisKindEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$Basis extends Basis {
  @override
  final BasisKindEnum kind;
  @override
  final String? ref;
  @override
  final String? note;

  factory _$Basis([void Function(BasisBuilder)? updates]) =>
      (BasisBuilder()..update(updates))._build();

  _$Basis._({required this.kind, this.ref, this.note}) : super._();
  @override
  Basis rebuild(void Function(BasisBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  BasisBuilder toBuilder() => BasisBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is Basis &&
        kind == other.kind &&
        ref == other.ref &&
        note == other.note;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, kind.hashCode);
    _$hash = $jc(_$hash, ref.hashCode);
    _$hash = $jc(_$hash, note.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'Basis')
          ..add('kind', kind)
          ..add('ref', ref)
          ..add('note', note))
        .toString();
  }
}

class BasisBuilder implements Builder<Basis, BasisBuilder> {
  _$Basis? _$v;

  BasisKindEnum? _kind;
  BasisKindEnum? get kind => _$this._kind;
  set kind(BasisKindEnum? kind) => _$this._kind = kind;

  String? _ref;
  String? get ref => _$this._ref;
  set ref(String? ref) => _$this._ref = ref;

  String? _note;
  String? get note => _$this._note;
  set note(String? note) => _$this._note = note;

  BasisBuilder() {
    Basis._defaults(this);
  }

  BasisBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _kind = $v.kind;
      _ref = $v.ref;
      _note = $v.note;
      _$v = null;
    }
    return this;
  }

  @override
  void replace(Basis other) {
    _$v = other as _$Basis;
  }

  @override
  void update(void Function(BasisBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  Basis build() => _build();

  _$Basis _build() {
    final _$result = _$v ??
        _$Basis._(
          kind: BuiltValueNullFieldError.checkNotNull(kind, r'Basis', 'kind'),
          ref: ref,
          note: note,
        );
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
