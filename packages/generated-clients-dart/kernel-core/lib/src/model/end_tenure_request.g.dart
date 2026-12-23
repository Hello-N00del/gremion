// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'end_tenure_request.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

const EndTenureRequestEndReasonEnum _$endTenureRequestEndReasonEnum_termEnd =
    const EndTenureRequestEndReasonEnum._('termEnd');
const EndTenureRequestEndReasonEnum _$endTenureRequestEndReasonEnum_resigned =
    const EndTenureRequestEndReasonEnum._('resigned');
const EndTenureRequestEndReasonEnum _$endTenureRequestEndReasonEnum_removed =
    const EndTenureRequestEndReasonEnum._('removed');
const EndTenureRequestEndReasonEnum _$endTenureRequestEndReasonEnum_succeeded =
    const EndTenureRequestEndReasonEnum._('succeeded');
const EndTenureRequestEndReasonEnum
    _$endTenureRequestEndReasonEnum_dataCorrection =
    const EndTenureRequestEndReasonEnum._('dataCorrection');
const EndTenureRequestEndReasonEnum
    _$endTenureRequestEndReasonEnum_unknownDefaultOpenApi =
    const EndTenureRequestEndReasonEnum._('unknownDefaultOpenApi');

EndTenureRequestEndReasonEnum _$endTenureRequestEndReasonEnumValueOf(
    String name) {
  switch (name) {
    case 'termEnd':
      return _$endTenureRequestEndReasonEnum_termEnd;
    case 'resigned':
      return _$endTenureRequestEndReasonEnum_resigned;
    case 'removed':
      return _$endTenureRequestEndReasonEnum_removed;
    case 'succeeded':
      return _$endTenureRequestEndReasonEnum_succeeded;
    case 'dataCorrection':
      return _$endTenureRequestEndReasonEnum_dataCorrection;
    case 'unknownDefaultOpenApi':
      return _$endTenureRequestEndReasonEnum_unknownDefaultOpenApi;
    default:
      return _$endTenureRequestEndReasonEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<EndTenureRequestEndReasonEnum>
    _$endTenureRequestEndReasonEnumValues = BuiltSet<
        EndTenureRequestEndReasonEnum>(const <EndTenureRequestEndReasonEnum>[
  _$endTenureRequestEndReasonEnum_termEnd,
  _$endTenureRequestEndReasonEnum_resigned,
  _$endTenureRequestEndReasonEnum_removed,
  _$endTenureRequestEndReasonEnum_succeeded,
  _$endTenureRequestEndReasonEnum_dataCorrection,
  _$endTenureRequestEndReasonEnum_unknownDefaultOpenApi,
]);

Serializer<EndTenureRequestEndReasonEnum>
    _$endTenureRequestEndReasonEnumSerializer =
    _$EndTenureRequestEndReasonEnumSerializer();

class _$EndTenureRequestEndReasonEnumSerializer
    implements PrimitiveSerializer<EndTenureRequestEndReasonEnum> {
  static const Map<String, Object> _toWire = const <String, Object>{
    'termEnd': 'term_end',
    'resigned': 'resigned',
    'removed': 'removed',
    'succeeded': 'succeeded',
    'dataCorrection': 'data_correction',
    'unknownDefaultOpenApi': 'unknown_default_open_api',
  };
  static const Map<Object, String> _fromWire = const <Object, String>{
    'term_end': 'termEnd',
    'resigned': 'resigned',
    'removed': 'removed',
    'succeeded': 'succeeded',
    'data_correction': 'dataCorrection',
    'unknown_default_open_api': 'unknownDefaultOpenApi',
  };

  @override
  final Iterable<Type> types = const <Type>[EndTenureRequestEndReasonEnum];
  @override
  final String wireName = 'EndTenureRequestEndReasonEnum';

  @override
  Object serialize(
          Serializers serializers, EndTenureRequestEndReasonEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  EndTenureRequestEndReasonEnum deserialize(
          Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      EndTenureRequestEndReasonEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$EndTenureRequest extends EndTenureRequest {
  @override
  final EndTenureRequestEndReasonEnum? endReason;
  @override
  final Date? endedOn;
  @override
  final bool? now;
  @override
  final Basis? basis;

  factory _$EndTenureRequest(
          [void Function(EndTenureRequestBuilder)? updates]) =>
      (EndTenureRequestBuilder()..update(updates))._build();

  _$EndTenureRequest._({this.endReason, this.endedOn, this.now, this.basis})
      : super._();
  @override
  EndTenureRequest rebuild(void Function(EndTenureRequestBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  EndTenureRequestBuilder toBuilder() =>
      EndTenureRequestBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is EndTenureRequest &&
        endReason == other.endReason &&
        endedOn == other.endedOn &&
        now == other.now &&
        basis == other.basis;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, endReason.hashCode);
    _$hash = $jc(_$hash, endedOn.hashCode);
    _$hash = $jc(_$hash, now.hashCode);
    _$hash = $jc(_$hash, basis.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'EndTenureRequest')
          ..add('endReason', endReason)
          ..add('endedOn', endedOn)
          ..add('now', now)
          ..add('basis', basis))
        .toString();
  }
}

class EndTenureRequestBuilder
    implements Builder<EndTenureRequest, EndTenureRequestBuilder> {
  _$EndTenureRequest? _$v;

  EndTenureRequestEndReasonEnum? _endReason;
  EndTenureRequestEndReasonEnum? get endReason => _$this._endReason;
  set endReason(EndTenureRequestEndReasonEnum? endReason) =>
      _$this._endReason = endReason;

  Date? _endedOn;
  Date? get endedOn => _$this._endedOn;
  set endedOn(Date? endedOn) => _$this._endedOn = endedOn;

  bool? _now;
  bool? get now => _$this._now;
  set now(bool? now) => _$this._now = now;

  BasisBuilder? _basis;
  BasisBuilder get basis => _$this._basis ??= BasisBuilder();
  set basis(BasisBuilder? basis) => _$this._basis = basis;

  EndTenureRequestBuilder() {
    EndTenureRequest._defaults(this);
  }

  EndTenureRequestBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _endReason = $v.endReason;
      _endedOn = $v.endedOn;
      _now = $v.now;
      _basis = $v.basis?.toBuilder();
      _$v = null;
    }
    return this;
  }

  @override
  void replace(EndTenureRequest other) {
    _$v = other as _$EndTenureRequest;
  }

  @override
  void update(void Function(EndTenureRequestBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  EndTenureRequest build() => _build();

  _$EndTenureRequest _build() {
    _$EndTenureRequest _$result;
    try {
      _$result = _$v ??
          _$EndTenureRequest._(
            endReason: endReason,
            endedOn: endedOn,
            now: now,
            basis: _basis?.build(),
          );
    } catch (_) {
      late String _$failedField;
      try {
        _$failedField = 'basis';
        _basis?.build();
      } catch (e) {
        throw BuiltValueNestedFieldError(
            r'EndTenureRequest', _$failedField, e.toString());
      }
      rethrow;
    }
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
