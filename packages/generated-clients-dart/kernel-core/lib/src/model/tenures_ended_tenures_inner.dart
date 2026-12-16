//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'tenures_ended_tenures_inner.g.dart';

/// TenuresEndedTenuresInner
///
/// Properties:
/// * [tenureId] 
/// * [rowVersion] 
/// * [changeId] 
@BuiltValue()
abstract class TenuresEndedTenuresInner implements Built<TenuresEndedTenuresInner, TenuresEndedTenuresInnerBuilder> {
  @BuiltValueField(wireName: r'tenureId')
  String get tenureId;

  @BuiltValueField(wireName: r'rowVersion')
  int get rowVersion;

  @BuiltValueField(wireName: r'changeId')
  String get changeId;

  TenuresEndedTenuresInner._();

  factory TenuresEndedTenuresInner([void updates(TenuresEndedTenuresInnerBuilder b)]) = _$TenuresEndedTenuresInner;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(TenuresEndedTenuresInnerBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<TenuresEndedTenuresInner> get serializer => _$TenuresEndedTenuresInnerSerializer();
}

class _$TenuresEndedTenuresInnerSerializer implements PrimitiveSerializer<TenuresEndedTenuresInner> {
  @override
  final Iterable<Type> types = const [TenuresEndedTenuresInner, _$TenuresEndedTenuresInner];

  @override
  final String wireName = r'TenuresEndedTenuresInner';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    TenuresEndedTenuresInner object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'tenureId';
    yield serializers.serialize(
      object.tenureId,
      specifiedType: const FullType(String),
    );
    yield r'rowVersion';
    yield serializers.serialize(
      object.rowVersion,
      specifiedType: const FullType(int),
    );
    yield r'changeId';
    yield serializers.serialize(
      object.changeId,
      specifiedType: const FullType(String),
    );
  }

  @override
  Object serialize(
    Serializers serializers,
    TenuresEndedTenuresInner object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required TenuresEndedTenuresInnerBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'tenureId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.tenureId = valueDes;
          break;
        case r'rowVersion':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(int),
          ) as int;
          result.rowVersion = valueDes;
          break;
        case r'changeId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.changeId = valueDes;
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  TenuresEndedTenuresInner deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = TenuresEndedTenuresInnerBuilder();
    final serializedList = (serialized as Iterable<Object?>).toList();
    final unhandled = <Object?>[];
    _deserializeProperties(
      serializers,
      serialized,
      specifiedType: specifiedType,
      serializedList: serializedList,
      unhandled: unhandled,
      result: result,
    );
    return result.build();
  }
}

