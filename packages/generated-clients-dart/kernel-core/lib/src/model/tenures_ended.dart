//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:gremion_kernel_core_client/src/model/tenures_ended_tenures_inner.dart';
import 'package:built_collection/built_collection.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'tenures_ended.g.dart';

/// TenuresEnded
///
/// Properties:
/// * [tenures] 
@BuiltValue()
abstract class TenuresEnded implements Built<TenuresEnded, TenuresEndedBuilder> {
  @BuiltValueField(wireName: r'tenures')
  BuiltList<TenuresEndedTenuresInner> get tenures;

  TenuresEnded._();

  factory TenuresEnded([void updates(TenuresEndedBuilder b)]) = _$TenuresEnded;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(TenuresEndedBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<TenuresEnded> get serializer => _$TenuresEndedSerializer();
}

class _$TenuresEndedSerializer implements PrimitiveSerializer<TenuresEnded> {
  @override
  final Iterable<Type> types = const [TenuresEnded, _$TenuresEnded];

  @override
  final String wireName = r'TenuresEnded';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    TenuresEnded object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'tenures';
    yield serializers.serialize(
      object.tenures,
      specifiedType: const FullType(BuiltList, [FullType(TenuresEndedTenuresInner)]),
    );
  }

  @override
  Object serialize(
    Serializers serializers,
    TenuresEnded object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required TenuresEndedBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'tenures':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(BuiltList, [FullType(TenuresEndedTenuresInner)]),
          ) as BuiltList<TenuresEndedTenuresInner>;
          result.tenures.replace(valueDes);
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  TenuresEnded deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = TenuresEndedBuilder();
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

