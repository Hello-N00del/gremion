// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'end_tenures_bulk_request.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

const EndTenuresBulkRequestEndReasonEnum
    _$endTenuresBulkRequestEndReasonEnum_termEnd =
    const EndTenuresBulkRequestEndReasonEnum._('termEnd');
const EndTenuresBulkRequestEndReasonEnum
    _$endTenuresBulkRequestEndReasonEnum_resigned =
    const EndTenuresBulkRequestEndReasonEnum._('resigned');
const EndTenuresBulkRequestEndReasonEnum
    _$endTenuresBulkRequestEndReasonEnum_removed =
    const EndTenuresBulkRequestEndReasonEnum._('removed');
const EndTenuresBulkRequestEndReasonEnum
    _$endTenuresBulkRequestEndReasonEnum_succeeded =
    const EndTenuresBulkRequestEndReasonEnum._('succeeded');
const EndTenuresBulkRequestEndReasonEnum
    _$endTenuresBulkRequestEndReasonEnum_dataCorrection =
    const EndTenuresBulkRequestEndReasonEnum._('dataCorrection');
const EndTenuresBulkRequestEndReasonEnum
    _$endTenuresBulkRequestEndReasonEnum_unknownDefaultOpenApi =
    const EndTenuresBulkRequestEndReasonEnum._('unknownDefaultOpenApi');

EndTenuresBulkRequestEndReasonEnum _$endTenuresBulkRequestEndReasonEnumValueOf(
    String name) {
  switch (name) {
    case 'termEnd':
      return _$endTenuresBulkRequestEndReasonEnum_termEnd;
    case 'resigned':
      return _$endTenuresBulkRequestEndReasonEnum_resigned;
    case 'removed':
      return _$endTenuresBulkRequestEndReasonEnum_removed;
    case 'succeeded':
      return _$endTenuresBulkRequestEndReasonEnum_succeeded;
    case 'dataCorrection':
      return _$endTenuresBulkRequestEndReasonEnum_dataCorrection;
    case 'unknownDefaultOpenApi':
      return _$endTenuresBulkRequestEndReasonEnum_unknownDefaultOpenApi;
    default:
      return _$endTenuresBulkRequestEndReasonEnum_unknownDefaultOpenApi;
  }
}

final BuiltSet<EndTenuresBulkRequestEndReasonEnum>
    _$endTenuresBulkRequestEndReasonEnumValues = BuiltSet<
        EndTenuresBulkRequestEndReasonEnum>(const <EndTenuresBulkRequestEndReasonEnum>[
  _$endTenuresBulkRequestEndReasonEnum_termEnd,
  _$endTenuresBulkRequestEndReasonEnum_resigned,
  _$endTenuresBulkRequestEndReasonEnum_removed,
  _$endTenuresBulkRequestEndReasonEnum_succeeded,
  _$endTenuresBulkRequestEndReasonEnum_dataCorrection,
  _$endTenuresBulkRequestEndReasonEnum_unknownDefaultOpenApi,
]);

Serializer<EndTenuresBulkRequestEndReasonEnum>
    _$endTenuresBulkRequestEndReasonEnumSerializer =
    _$EndTenuresBulkRequestEndReasonEnumSerializer();

class _$EndTenuresBulkRequestEndReasonEnumSerializer
    implements PrimitiveSerializer<EndTenuresBulkRequestEndReasonEnum> {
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
  final Iterable<Type> types = const <Type>[EndTenuresBulkRequestEndReasonEnum];
  @override
  final String wireName = 'EndTenuresBulkRequestEndReasonEnum';

  @override
  Object serialize(
          Serializers serializers, EndTenuresBulkRequestEndReasonEnum object,
          {FullType specifiedType = FullType.unspecified}) =>
      _toWire[object.name] ?? object.name;

  @override
  EndTenuresBulkRequestEndReasonEnum deserialize(
          Serializers serializers, Object serialized,
          {FullType specifiedType = FullType.unspecified}) =>
      EndTenuresBulkRequestEndReasonEnum.valueOf(
          _fromWire[serialized] ?? (serialized is String ? serialized : ''));
}

class _$EndTenuresBulkRequest extends EndTenuresBulkRequest {
  @override
  final BuiltList<String> tenureIds;
  @override
  final EndTenuresBulkRequestEndReasonEnum? endReason;
  @override
  final Date? endedOn;
  @override
  final bool? now;
  @override
  final Basis? basis;

  factory _$EndTenuresBulkRequest(
          [void Function(EndTenuresBulkRequestBuilder)? updates]) =>
      (EndTenuresBulkRequestBuilder()..update(updates))._build();

  _$EndTenuresBulkRequest._(
      {required this.tenureIds,
      this.endReason,
      this.endedOn,
      this.now,
      this.basis})
      : super._();
  @override
  EndTenuresBulkRequest rebuild(
          void Function(EndTenuresBulkRequestBuilder) updates) =>
      (toBuilder()..update(updates)).build();

  @override
  EndTenuresBulkRequestBuilder toBuilder() =>
      EndTenuresBulkRequestBuilder()..replace(this);

  @override
  bool operator ==(Object other) {
    if (identical(other, this)) return true;
    return other is EndTenuresBulkRequest &&
        tenureIds == other.tenureIds &&
        endReason == other.endReason &&
        endedOn == other.endedOn &&
        now == other.now &&
        basis == other.basis;
  }

  @override
  int get hashCode {
    var _$hash = 0;
    _$hash = $jc(_$hash, tenureIds.hashCode);
    _$hash = $jc(_$hash, endReason.hashCode);
    _$hash = $jc(_$hash, endedOn.hashCode);
    _$hash = $jc(_$hash, now.hashCode);
    _$hash = $jc(_$hash, basis.hashCode);
    _$hash = $jf(_$hash);
    return _$hash;
  }

  @override
  String toString() {
    return (newBuiltValueToStringHelper(r'EndTenuresBulkRequest')
          ..add('tenureIds', tenureIds)
          ..add('endReason', endReason)
          ..add('endedOn', endedOn)
          ..add('now', now)
          ..add('basis', basis))
        .toString();
  }
}

class EndTenuresBulkRequestBuilder
    implements Builder<EndTenuresBulkRequest, EndTenuresBulkRequestBuilder> {
  _$EndTenuresBulkRequest? _$v;

  ListBuilder<String>? _tenureIds;
  ListBuilder<String> get tenureIds =>
      _$this._tenureIds ??= ListBuilder<String>();
  set tenureIds(ListBuilder<String>? tenureIds) =>
      _$this._tenureIds = tenureIds;

  EndTenuresBulkRequestEndReasonEnum? _endReason;
  EndTenuresBulkRequestEndReasonEnum? get endReason => _$this._endReason;
  set endReason(EndTenuresBulkRequestEndReasonEnum? endReason) =>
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

  EndTenuresBulkRequestBuilder() {
    EndTenuresBulkRequest._defaults(this);
  }

  EndTenuresBulkRequestBuilder get _$this {
    final $v = _$v;
    if ($v != null) {
      _tenureIds = $v.tenureIds.toBuilder();
      _endReason = $v.endReason;
      _endedOn = $v.endedOn;
      _now = $v.now;
      _basis = $v.basis?.toBuilder();
      _$v = null;
    }
    return this;
  }

  @override
  void replace(EndTenuresBulkRequest other) {
    _$v = other as _$EndTenuresBulkRequest;
  }

  @override
  void update(void Function(EndTenuresBulkRequestBuilder)? updates) {
    if (updates != null) updates(this);
  }

  @override
  EndTenuresBulkRequest build() => _build();

  _$EndTenuresBulkRequest _build() {
    _$EndTenuresBulkRequest _$result;
    try {
      _$result = _$v ??
          _$EndTenuresBulkRequest._(
            tenureIds: tenureIds.build(),
            endReason: endReason,
            endedOn: endedOn,
            now: now,
            basis: _basis?.build(),
          );
    } catch (_) {
      late String _$failedField;
      try {
        _$failedField = 'tenureIds';
        tenureIds.build();

        _$failedField = 'basis';
        _basis?.build();
      } catch (e) {
        throw BuiltValueNestedFieldError(
            r'EndTenuresBulkRequest', _$failedField, e.toString());
      }
      rethrow;
    }
    replace(_$result);
    return _$result;
  }
}

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
